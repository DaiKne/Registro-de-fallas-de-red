import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import {
  executeSystemBackupAndDestroy,
  fetchSystemIntegrations,
  fetchSystemTeardownStatus,
  updateSystemIntegrations,
} from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

export const SYSTEM_CONFIRMATION_PHRASE = 'ELIMINAR TODO REGISTRO-NOC';
export const DEFAULT_DRIVE_TARGET_EMAIL = 'indriagodiego6@gmail.com';

const INTEGRATION_ITEMS = Object.freeze([
  { key: 'saeplus', label: 'SaePlus', icon: 'radio' },
  { key: 'adminolt', label: 'AdminOLT', icon: 'server' },
  { key: 'smartolt', label: 'SmartOLT', icon: 'activity' },
]);

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

let statusData = null;
let statusLoaded = false;
let lastStatusLoadedAt = 0;
let lastStatusApiBase = '';
let isLoading = false;
let loadError = '';
let isExecuting = false;
let destroyedResult = null;
let partialResult = null;
let requestEpoch = 0;

let integrationsState = null;
let integrationsLoaded = false;
let lastIntegrationsLoadedAt = 0;
let lastIntegrationsApiBase = '';
let isLoadingIntegrations = false;
let isUpdatingIntegrations = false;
let integrationsError = '';
let integrationsEpoch = 0;

function isStatusCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    statusLoaded &&
    !loadError &&
    lastStatusApiBase === apiBase &&
    Date.now() - lastStatusLoadedAt < ttlMs
  );
}

function isIntegrationsCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    integrationsLoaded &&
    !integrationsError &&
    lastIntegrationsApiBase === apiBase &&
    Date.now() - lastIntegrationsLoadedAt < ttlMs
  );
}

export function invalidateSistemaGestionCache() {
  lastStatusLoadedAt = 0;
  lastIntegrationsLoadedAt = 0;
}

let getRoleHandler = null;
let onSystemDestroyedHandler = null;
let onUnauthorizedHandler = null;
let onIntegrationsChangedHandler = null;

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

function resolveActorRole(actorRole) {
  if (actorRole !== undefined && actorRole !== null && String(actorRole).trim() !== '') {
    return String(actorRole).trim().toLowerCase();
  }
  if (typeof getRoleHandler === 'function') {
    const fromCallback = String(getRoleHandler() || '').trim().toLowerCase();
    if (fromCallback) return fromCallback;
  }
  return String(loadSession()?.role || '').trim().toLowerCase();
}

function isSuperadmin(actorRole) {
  return resolveActorRole(actorRole) === AUTH_ROLES.SUPERADMIN;
}

function isSistemaTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'sistema';
}

function getExpectedPhrase() {
  const raw = String(statusData?.confirmationPhrase ?? '').trim();
  return raw || SYSTEM_CONFIRMATION_PHRASE;
}

function getTargetEmail() {
  const raw = String(
    destroyedResult?.backup?.targetEmail ??
      partialResult?.backup?.targetEmail ??
      statusData?.targetEmail ??
      statusData?.checks?.drive?.targetEmail ??
      ''
  ).trim();
  return raw || DEFAULT_DRIVE_TARGET_EMAIL;
}

function safeHttpsUrl(rawUrl) {
  const candidate = String(rawUrl ?? '').trim();
  if (!candidate || !/^https:\/\//i.test(candidate)) {
    return '';
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function truncateHash(hash, maxLen = 16) {
  const clean = String(hash ?? '').trim();
  if (!clean) return '—';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

function setModalStatus(html, tone = '') {
  const statusEl = $('stModalStatus');
  if (!statusEl) return;
  statusEl.className = 'teardown-modal-status';
  if (tone) {
    statusEl.classList.add(tone);
  }
  statusEl.innerHTML = html;
}

function setModalControlsDisabled(disabled) {
  const ids = [
    'btnConfirmSystemTeardown',
    'btnCancelSystemTeardown',
    'btnCloseSystemTeardownModal',
    'stConfirmText',
    'stSuperadminClave',
  ];
  for (const id of ids) {
    const el = $(id);
    if (el) el.disabled = Boolean(disabled);
  }
}

function syncConfirmButtonState() {
  const btn = $('btnConfirmSystemTeardown');
  if (!btn) return;
  const confirmText = String($('stConfirmText')?.value ?? '').trim();
  const clave = String($('stSuperadminClave')?.value ?? '').trim();
  btn.disabled = isExecuting || confirmText !== getExpectedPhrase() || !clave;
}

function renderChecklistItem({ icon, title, detail, ok, pending }) {
  const stateClass = pending ? 'is-loading' : ok ? 'is-ok' : 'is-pending';
  const badgeIcon = pending ? 'refresh' : ok ? 'check-circle' : 'alert-triangle';
  const badgeLabel = pending ? 'Verificando…' : ok ? 'Listo' : 'Pendiente';

  return `<div class="teardown-check-item ${stateClass}">
    <div class="teardown-check-icon">${renderIcon(icon, 'icon-sm')}</div>
    <div class="teardown-check-body">
      <div class="teardown-check-title">${escapeHtml(title)}</div>
      <div class="teardown-check-detail">${escapeHtml(detail)}</div>
    </div>
    <span class="teardown-check-badge">
      ${renderIcon(badgeIcon, 'icon-xs')}
      <span>${escapeHtml(badgeLabel)}</span>
    </span>
  </div>`;
}

function renderDestroyedResultCard() {
  const backup = destroyedResult?.backup || {};
  const teardown = destroyedResult?.teardown || {};
  const targetEmail = String(backup.targetEmail || DEFAULT_DRIVE_TARGET_EMAIL).trim();
  const folderName = String(backup.folderName || '').trim();
  const safeFolderUrl = safeHttpsUrl(backup.folderUrl);
  const files = Array.isArray(backup.files) ? backup.files : [];
  const kvDeleted = Number(teardown.kvDeletedKeys ?? 0);
  const d1Dropped = Number(teardown.d1DroppedTables ?? 0);
  const workerName = String(teardown.workerName || statusData?.workerName || '—').trim();
  const workerDeleted = Boolean(teardown.workerDeleted);

  const folderLinkHtml = safeFolderUrl
    ? `<a class="btn teardown-drive-link" href="${escapeHtml(safeFolderUrl)}" target="_blank" rel="noopener noreferrer">
        ${renderIcon('folder-check', 'icon-sm')}
        <span>Abrir carpeta en Google Drive</span>
      </a>`
    : '';

  const filesHtml = files.length
    ? `<ul class="teardown-files-list">
        ${files
          .map((file) => {
            const name = String(file?.name || 'archivo').trim();
            const size = formatBytes(file?.size);
            const hashLabel = file?.sha256 ? 'SHA-256' : file?.md5 ? 'MD5' : '';
            const hashValue = file?.sha256 || file?.md5 || '';
            const safeHash = hashLabel ? `${hashLabel}: ${truncateHash(hashValue)}` : 'Verificado';
            return `<li class="teardown-file-row">
              <div class="teardown-file-main">
                ${renderIcon('file-code', 'icon-xs')}
                <span class="teardown-file-name">${escapeHtml(name)}</span>
              </div>
              <div class="teardown-file-meta">
                <span>${escapeHtml(size)}</span>
                <span class="teardown-file-hash">${escapeHtml(safeHash)}</span>
              </div>
            </li>`;
          })
          .join('')}
      </ul>`
    : '<p class="teardown-muted">No se devolvió detalle de archivos individuales.</p>';

  return `<div class="teardown-result-card">
    <div class="teardown-result-head">
      <div class="teardown-result-icon">${renderIcon('check-circle', 'icon-lg')}</div>
      <div>
        <h3 class="teardown-result-title">Respaldo verificado y sistema desmantelado</h3>
        <p class="teardown-result-desc">
          El respaldo completo fue subido y verificado en Google Drive de <strong>${escapeHtml(targetEmail)}</strong>${
            folderName ? ` (carpeta <code>${escapeHtml(folderName)}</code>)` : ''
          }.
        </p>
      </div>
    </div>

    ${folderLinkHtml ? `<div class="teardown-result-actions">${folderLinkHtml}</div>` : ''}

    <div class="teardown-result-section">
      <h4 class="teardown-subtitle">Archivos respaldados y verificados</h4>
      ${filesHtml}
    </div>

    <div class="teardown-result-section">
      <h4 class="teardown-subtitle">Resumen de eliminación</h4>
      <div class="teardown-summary-grid">
        <div class="teardown-summary-item">
          <span class="teardown-summary-label">Claves KV eliminadas</span>
          <span class="teardown-summary-value">${escapeHtml(String(kvDeleted))}</span>
        </div>
        <div class="teardown-summary-item">
          <span class="teardown-summary-label">Tablas D1 eliminadas</span>
          <span class="teardown-summary-value">${escapeHtml(String(d1Dropped))}</span>
        </div>
        <div class="teardown-summary-item">
          <span class="teardown-summary-label">Worker eliminado</span>
          <span class="teardown-summary-value">${escapeHtml(workerName)} · ${workerDeleted ? 'Eliminado' : 'Pendiente'}</span>
        </div>
      </div>
    </div>
  </div>`;
}

function renderPartialResultCard() {
  const info = partialResult || {};
  const backup = info.backup || {};
  const partialTeardown = info.partialTeardown || {};
  const targetEmail = getTargetEmail();
  const folderUrl = safeHttpsUrl(backup.folderUrl);
  const failedStep = String(info.failedStep || 'desconocido').trim();
  const message = String(info.message || 'Fallo parcial durante la eliminación.').trim();
  const errorMessage = String(info.errorMessage || '').trim();
  const kvDeleted = Number(partialTeardown.kvDeletedKeys ?? 0);
  const d1Dropped = Number(partialTeardown.d1DroppedTables ?? 0);
  const workerDeleted = Boolean(partialTeardown.workerDeleted);

  const linkHtml = folderUrl
    ? `<div class="teardown-result-link">
        <a class="btn btn-compact" href="${escapeHtml(folderUrl)}" target="_blank" rel="noopener noreferrer">
          ${renderIcon('folder-check', 'icon-sm')}
          <span>Abrir respaldo verificado en Google Drive</span>
        </a>
      </div>`
    : `<div class="teardown-result-note">No se recibió enlace de carpeta desde Google Drive. Verifica manualmente en ${escapeHtml(targetEmail)}.</div>`;

  return `<div class="teardown-result-card is-partial" role="alert">
    <div class="teardown-result-head">
      <div class="teardown-result-icon">${renderIcon('alert-triangle')}</div>
      <div>
        <h3 class="teardown-result-title">Desmantelamiento parcial (paso fallido: ${escapeHtml(failedStep)})</h3>
        <p class="teardown-result-subtitle">
          El respaldo fue verificado en Google Drive de <strong>${escapeHtml(targetEmail)}</strong> antes de iniciar la eliminación.
        </p>
      </div>
    </div>
    <p class="teardown-result-note">${escapeHtml(message)}${errorMessage ? ` — ${escapeHtml(errorMessage)}` : ''}</p>
    ${linkHtml}
    <div class="teardown-result-summary">
      <div class="teardown-summary-item">
        <span class="teardown-summary-label">Claves KV eliminadas</span>
        <strong class="teardown-summary-value">${kvDeleted}</strong>
      </div>
      <div class="teardown-summary-item">
        <span class="teardown-summary-label">Tablas D1 eliminadas</span>
        <strong class="teardown-summary-value">${d1Dropped}</strong>
      </div>
      <div class="teardown-summary-item">
        <span class="teardown-summary-label">Worker eliminado</span>
        <strong class="teardown-summary-value">${workerDeleted ? 'Sí' : 'Pendiente (eliminar manualmente en Cloudflare)'}</strong>
      </div>
    </div>
    <p class="teardown-result-note">Conserva el enlace de Google Drive y finaliza manualmente cualquier recurso pendiente en el panel de Cloudflare.</p>
  </div>`;
}

export function hasDestroyedSystemResult() {
  return Boolean(destroyedResult || partialResult);
}

function renderIntegrationsControlCard() {
  const integrations =
    integrationsState?.integrations && typeof integrationsState.integrations === 'object'
      ? integrationsState.integrations
      : null;
  const serviceStates = INTEGRATION_ITEMS.map(({ key, label, icon }) => {
    const entry = integrations?.[key];
    const enabled = entry ? entry.enabled !== false : true;
    const updatedAt = entry?.updatedAt ? String(entry.updatedAt).trim() : '';
    let detail = 'Operando normalmente';
    if (!enabled) {
      detail = updatedAt
        ? `Desactivado · ${updatedAt}`
        : 'Desactivado temporalmente hasta que se reactive';
    } else if (updatedAt) {
      detail = `Reactivado · ${updatedAt}`;
    }

    return { key, label, icon, enabled, detail };
  });

  const allEnabled = integrations
    ? Boolean(integrationsState?.allEnabled ?? serviceStates.every((s) => s.enabled))
    : serviceStates.every((s) => s.enabled);
  const allDisabled = integrations
    ? Boolean(integrationsState?.allDisabled ?? serviceStates.every((s) => !s.enabled))
    : serviceStates.every((s) => !s.enabled);

  const controlsDisabled = isLoadingIntegrations || isUpdatingIntegrations || isExecuting;
  const disabledAttr = controlsDisabled ? ' disabled' : '';

  let masterButtonsHtml = '';
  if (allEnabled) {
    masterButtonsHtml = `<button type="button" class="btn btn-warn btn-compact" data-sistema-toggle-all="disable"${disabledAttr}>
      ${renderIcon('lock', 'icon-xs')}
      <span>${isUpdatingIntegrations ? 'Aplicando…' : 'Desactivar SaePlus, SmartOLT y AdminOLT'}</span>
    </button>`;
  } else if (allDisabled) {
    masterButtonsHtml = `<button type="button" class="btn btn-compact" data-sistema-toggle-all="enable"${disabledAttr}>
      ${renderIcon('check-circle', 'icon-xs')}
      <span>${isUpdatingIntegrations ? 'Aplicando…' : 'Reactivar SaePlus, SmartOLT y AdminOLT'}</span>
    </button>`;
  } else {
    masterButtonsHtml = `<button type="button" class="btn btn-compact" data-sistema-toggle-all="enable"${disabledAttr}>
      ${renderIcon('check-circle', 'icon-xs')}
      <span>Reactivar todas</span>
    </button>
    <button type="button" class="btn btn-warn btn-compact" data-sistema-toggle-all="disable"${disabledAttr}>
      ${renderIcon('lock', 'icon-xs')}
      <span>Desactivar todas</span>
    </button>`;
  }

  const errorHtml = integrationsError
    ? `<div class="teardown-error-banner" role="alert">
        <div class="teardown-error-text">
          ${renderIcon('alert-triangle', 'icon-sm')}
          <span>${escapeHtml(integrationsError)}</span>
        </div>
        <button type="button" class="btn ghost btn-compact" data-sistema-integrations-refresh${disabledAttr}>
          ${renderIcon('refresh', 'icon-xs')}
          <span>Reintentar</span>
        </button>
      </div>`
    : '';

  const servicesHtml = serviceStates
    .map((svc) => {
      const stateClass = svc.enabled ? 'is-enabled' : 'is-disabled';
      const badgeLabel = svc.enabled ? 'Activo' : 'Desactivado';
      const badgeIcon = svc.enabled ? 'check-circle' : 'alert-triangle';
      const nextEnabled = svc.enabled ? '0' : '1';
      const actionLabel = svc.enabled ? 'Desactivar' : 'Reactivar';
      const actionClass = svc.enabled ? 'btn ghost btn-compact' : 'btn btn-compact';

      return `<div class="integration-service-item ${stateClass}">
        <div class="integration-service-head">
          <div class="integration-service-title-wrap">
            <span class="integration-service-icon">${renderIcon(svc.icon, 'icon-xs')}</span>
            <span class="integration-service-name">${escapeHtml(svc.label)}</span>
          </div>
          <span class="integration-service-badge ${stateClass}">
            ${renderIcon(badgeIcon, 'icon-xs')}
            <span>${escapeHtml(badgeLabel)}</span>
          </span>
        </div>
        <div class="integration-service-detail">${escapeHtml(svc.detail)}</div>
        <div class="integration-service-actions">
          <button type="button" class="${actionClass}" data-sistema-toggle-service="${escapeHtml(svc.key)}" data-next-enabled="${nextEnabled}"${disabledAttr}>
            <span>${escapeHtml(actionLabel)}</span>
          </button>
        </div>
      </div>`;
    })
    .join('');

  return `<div class="integrations-control-card">
    <div class="integrations-card-head">
      <div class="teardown-card-title-wrap">
        <span class="teardown-card-icon">${renderIcon('settings', 'icon-sm')}</span>
        <div>
          <h3 class="teardown-card-title">Control temporal de integraciones</h3>
          <p class="teardown-card-desc">
            Desactiva o reactiva temporalmente SaePlus, SmartOLT y AdminOLT. Permanecerán en el estado elegido hasta que vuelvas a cambiarlo.
          </p>
        </div>
      </div>
      <div class="integrations-master-actions">
        <button type="button" class="btn ghost btn-compact" data-sistema-integrations-refresh${disabledAttr}>
          ${renderIcon('refresh', 'icon-xs')}
          <span>${isLoadingIntegrations ? 'Cargando…' : 'Actualizar'}</span>
        </button>
        ${masterButtonsHtml}
      </div>
    </div>

    ${errorHtml}

    <div class="integrations-service-grid">
      ${servicesHtml}
    </div>
  </div>`;
}

export function renderSistemaGestion(actorRole) {
  const listEl = $('gList');
  if (destroyedResult) {
    const targetEmail = getTargetEmail();
    const titleEl = $('gSectionTitle');
    if (titleEl) {
      titleEl.textContent = 'Sistema · Respaldo y desmantelamiento';
    }
    const subtitleEl = $('gSectionSubtitle');
    if (subtitleEl) {
      subtitleEl.textContent = `Respaldo verificado en ${targetEmail} · Sistema desmantelado`;
    }
    if (listEl) {
      listEl.innerHTML = renderDestroyedResultCard();
    }
    return;
  }

  if (partialResult) {
    const targetEmail = getTargetEmail();
    const titleEl = $('gSectionTitle');
    if (titleEl) {
      titleEl.textContent = 'Sistema · Respaldo y desmantelamiento';
    }
    const subtitleEl = $('gSectionSubtitle');
    if (subtitleEl) {
      subtitleEl.textContent = `Respaldo verificado en ${targetEmail} · Eliminación parcial pendiente`;
    }
    if (listEl) {
      listEl.innerHTML = renderPartialResultCard();
    }
    return;
  }

  if (!isSuperadmin(actorRole)) {
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">Acceso restringido al respaldo y desmantelamiento del sistema.</div>';
    }
    return;
  }

  const targetEmail = getTargetEmail();
  const titleEl = $('gSectionTitle');
  if (titleEl) {
    titleEl.textContent = 'Sistema · Respaldo y desmantelamiento';
  }

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    if (isLoading && !statusData) {
      subtitleEl.textContent = `Verificando requisitos e inventario para Google Drive (${targetEmail})…`;
    } else if (statusData) {
      const inv = statusData.inventory || {};
      const stateText = statusData.ready ? 'Requisitos verificados' : 'Requisitos pendientes';
      subtitleEl.textContent = `${stateText} · Destino: ${targetEmail} · ${Number(inv.tableCount ?? 0)} tablas, ${Number(inv.totalRows ?? 0)} filas, ${Number(inv.kvKeyCount ?? 0)} claves KV`;
    } else {
      subtitleEl.textContent = `Respaldo total en Google Drive (${targetEmail}) y desmantelamiento controlado`;
    }
  }

  if (!listEl) return;

  const checks = statusData?.checks || {};
  const drive = checks.drive || {};
  const cf = checks.cloudflare || {};
  const snapshot = checks.snapshot || {};
  const dbCheck = checks.database || {};
  const inventory = statusData?.inventory || {};
  const missingSecrets = Array.isArray(statusData?.missingSecrets)
    ? statusData.missingSecrets.map((s) => String(s || '').trim()).filter(Boolean)
    : [];

  const rootFolder = String(drive.rootFolderName || statusData?.rootFolderName || 'Registro-NOC').trim();
  const workerName = String(cf.workerName || statusData?.workerName || 'sin definir').trim();
  const snapFiles = snapshot.fileCount !== null && snapshot.fileCount !== undefined ? `${snapshot.fileCount} archivos` : 'conteo pendiente';
  const snapSize = formatBytes(snapshot.compressedBytes);
  const tableCount = Number(inventory.tableCount ?? 0);
  const totalRows = Number(inventory.totalRows ?? 0);
  const kvKeyCount = Number(inventory.kvKeyCount ?? 0);

  const errorBannerHtml = loadError
    ? `<div class="teardown-error-banner" role="alert">
        <div class="teardown-error-text">
          ${renderIcon('alert-triangle', 'icon-sm')}
          <span>${escapeHtml(loadError)}</span>
        </div>
        <button type="button" class="btn ghost btn-compact" data-sistema-refresh${isLoading || isExecuting ? ' disabled' : ''}>
          ${renderIcon('refresh', 'icon-xs')}
          <span>Reintentar</span>
        </button>
      </div>`
    : '';

  const missingHtml =
    statusData && !statusData.ready && missingSecrets.length > 0
      ? `<div class="teardown-missing-list">
          <div class="teardown-missing-title">
            ${renderIcon('alert-triangle', 'icon-xs')}
            <span>Secretos o variables faltantes (solo nombres)</span>
          </div>
          <ul>
            ${missingSecrets.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join('')}
          </ul>
        </div>`
      : '';

  const statusCardHtml = `<div class="teardown-status-card">
    <div class="teardown-card-head">
      <div class="teardown-card-title-wrap">
        <span class="teardown-card-icon">${renderIcon('shield', 'icon-sm')}</span>
        <div>
          <h3 class="teardown-card-title">Pre-requisitos e inventario</h3>
          <p class="teardown-card-desc">Se verifican todos los accesos antes de habilitar el respaldo y eliminación.</p>
        </div>
      </div>
      <button type="button" class="btn ghost btn-compact" data-sistema-refresh${isLoading || isExecuting ? ' disabled' : ''}>
        ${renderIcon('refresh', 'icon-xs')}
        <span>${isLoading ? 'Verificando…' : 'Reverificar estado'}</span>
      </button>
    </div>

    ${errorBannerHtml}

    <div class="teardown-checklist">
      ${renderChecklistItem({
        icon: 'cloud-check',
        title: 'Google Drive OAuth2',
        detail: `Cuenta destino: ${targetEmail} · Carpeta raíz: ${rootFolder}`,
        ok: Boolean(drive.ok),
        pending: isLoading && !statusData,
      })}
      ${renderChecklistItem({
        icon: 'server',
        title: 'API de Cloudflare',
        detail: `Worker objetivo: ${workerName}`,
        ok: Boolean(cf.ok),
        pending: isLoading && !statusData,
      })}
      ${renderChecklistItem({
        icon: 'file-code',
        title: 'Snapshot del código fuente',
        detail: snapshot.ok
          ? `${snapFiles} · Tamaño comprimido: ${snapSize}`
          : 'Paquete sistema-completo.zip no disponible o sin verificar',
        ok: Boolean(snapshot.ok),
        pending: isLoading && !statusData,
      })}
      ${renderChecklistItem({
        icon: 'shield',
        title: 'Base de datos D1 + KV',
        detail: `${tableCount} tablas · ${totalRows} filas · ${kvKeyCount} claves KV${
          dbCheck.kvBound === false ? ' (KV no enlazado)' : ''
        }`,
        ok: Boolean(dbCheck.ok),
        pending: isLoading && !statusData,
      })}
    </div>

    ${missingHtml}
  </div>`;

  const openDisabled = !statusData?.ready || isLoading || isExecuting ? ' disabled' : '';

  const dangerCardHtml = `<div class="danger-zone-card">
    <div class="danger-zone-head">
      <div class="danger-zone-icon">${renderIcon('alert-triangle')}</div>
      <div>
        <h3 class="danger-zone-title">Zona de peligro</h3>
        <p class="danger-zone-desc">
          Respalda la base de datos (<code>.sql</code> + <code>.json</code>), <code>CIERRES_KV</code>, el código fuente (<code>.zip</code>) y <code>backup-manifest.json</code> en el Google Drive de <strong>${escapeHtml(targetEmail)}</strong>.
          Solo después de verificar tamaño y MD5 en Google Drive se eliminan KV, todas las tablas D1 y el Worker desplegado.
        </p>
      </div>
    </div>
    <div class="danger-zone-actions">
      <span class="danger-zone-note">
        ${renderIcon('lock', 'icon-xs')}
        <span>Requiere frase exacta de confirmación y tu clave actual de acceso.</span>
      </span>
      <button type="button" class="btn btn-danger" data-sistema-open-teardown${openDisabled}>
        ${renderIcon('trash', 'icon-sm')}
        <span>Respaldar y eliminar todo el sistema</span>
      </button>
    </div>
  </div>`;

  const integrationsCardHtml = renderIntegrationsControlCard();
  listEl.innerHTML = integrationsCardHtml + statusCardHtml + dangerCardHtml;
}

export async function loadSistemaIntegrations(
  actorRole,
  { force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}
) {
  if (!isSuperadmin(actorRole)) {
    return false;
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoadingIntegrations || isIntegrationsCacheFresh(requestApiBase, ttlMs))) {
    return true;
  }

  const epoch = ++integrationsEpoch;
  isLoadingIntegrations = true;
  integrationsError = '';
  if (isSistemaTabActive()) {
    renderSistemaGestion(actorRole);
  }

  try {
    const res = await fetchSystemIntegrations(requestApiBase);
    if (epoch !== integrationsEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }
    integrationsState = res;
    integrationsLoaded = true;
    lastIntegrationsLoadedAt = Date.now();
    lastIntegrationsApiBase = requestApiBase;
    integrationsError = '';
    return true;
  } catch (err) {
    if (epoch !== integrationsEpoch) {
      return false;
    }
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return false;
    }
    integrationsError = err?.message || 'No se pudo consultar el estado de las integraciones.';
    return false;
  } finally {
    if (epoch === integrationsEpoch && store.apiBaseUrl === requestApiBase) {
      isLoadingIntegrations = false;
      if (isSistemaTabActive()) {
        renderSistemaGestion(actorRole);
      }
    }
  }
}

export async function handleToggleIntegrations(payload, actorRole) {
  if (!isSuperadmin(actorRole) || isUpdatingIntegrations || isExecuting) {
    return false;
  }

  const epoch = ++integrationsEpoch;
  const requestApiBase = store.apiBaseUrl;
  isUpdatingIntegrations = true;
  integrationsError = '';
  if (isSistemaTabActive()) {
    renderSistemaGestion(actorRole);
  }

  try {
    const res = await updateSystemIntegrations(requestApiBase, payload);
    if (epoch !== integrationsEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }
    integrationsState = res;
    integrationsLoaded = true;
    lastIntegrationsLoadedAt = Date.now();
    lastIntegrationsApiBase = requestApiBase;
    integrationsError = '';
    isUpdatingIntegrations = false;
    onIntegrationsChangedHandler?.(res);
    if (isSistemaTabActive()) {
      renderSistemaGestion(actorRole);
    }

    if (typeof payload?.enabled === 'boolean') {
      showToast(
        payload.enabled
          ? 'SaePlus, SmartOLT y AdminOLT reactivados'
          : 'SaePlus, SmartOLT y AdminOLT desactivados temporalmente',
        payload.enabled ? 'check-circle' : 'lock'
      );
    } else if (payload?.services && typeof payload.services === 'object') {
      const entries = Object.entries(payload.services);
      if (entries.length === 1) {
        const [key, enabled] = entries[0];
        const meta = INTEGRATION_ITEMS.find((item) => item.key === key);
        const label = meta ? meta.label : key;
        showToast(
          enabled
            ? `${label} reactivado`
            : `${label} desactivado temporalmente`,
          enabled ? 'check-circle' : 'lock'
        );
      } else {
        showToast('Estado de integraciones actualizado', 'check-circle');
      }
    }
    return true;
  } catch (err) {
    if (epoch !== integrationsEpoch) {
      return false;
    }
    isUpdatingIntegrations = false;
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return false;
    }
    integrationsError = err?.message || 'No se pudo actualizar el estado de las integraciones.';
    if (isSistemaTabActive()) {
      renderSistemaGestion(actorRole);
    }
    showToast(integrationsError, 'alert-triangle');
    return false;
  }
}

export async function loadSistemaTeardownStatus(
  actorRole,
  { force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}
) {
  if (!isSuperadmin(actorRole)) {
    if (isSistemaTabActive()) {
      renderSistemaGestion(actorRole);
    }
    return false;
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoading || isStatusCacheFresh(requestApiBase, ttlMs))) {
    return true;
  }

  const epoch = ++requestEpoch;
  isLoading = true;
  loadError = '';
  if (isSistemaTabActive()) {
    renderSistemaGestion(actorRole);
  }

  try {
    const res = await fetchSystemTeardownStatus(requestApiBase);
    if (epoch !== requestEpoch || store.apiBaseUrl !== requestApiBase) {
      return false;
    }
    statusData = res;
    statusLoaded = true;
    lastStatusLoadedAt = Date.now();
    lastStatusApiBase = requestApiBase;
    loadError = '';
    return true;
  } catch (err) {
    if (epoch !== requestEpoch) {
      return false;
    }
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return false;
    }
    loadError = err?.message || 'No se pudo consultar el estado de respaldo y desmantelamiento.';
    return false;
  } finally {
    if (epoch === requestEpoch && store.apiBaseUrl === requestApiBase) {
      isLoading = false;
      if (isSistemaTabActive()) {
        renderSistemaGestion(actorRole);
      }
    }
  }
}

export function openSystemTeardownModal(actorRole) {
  if (!isSuperadmin(actorRole) || !statusData?.ready || isExecuting || destroyedResult) {
    return false;
  }

  const expectedPhraseEl = $('stExpectedPhrase');
  if (expectedPhraseEl) {
    expectedPhraseEl.textContent = getExpectedPhrase();
  }

  const targetEmailEl = $('stTargetEmail');
  if (targetEmailEl) {
    targetEmailEl.textContent = getTargetEmail();
  }

  const confirmInput = $('stConfirmText');
  if (confirmInput) confirmInput.value = '';

  const claveInput = $('stSuperadminClave');
  if (claveInput) claveInput.value = '';

  setModalStatus('');
  setModalControlsDisabled(false);
  syncConfirmButtonState();

  const modalEl = $('systemTeardownModal');
  modalEl?.classList?.add('show');
  confirmInput?.focus?.();
  return true;
}

export function closeSystemTeardownModal({ force = false } = {}) {
  if (isExecuting && !force) {
    return false;
  }
  $('systemTeardownModal')?.classList?.remove('show');
  const claveInput = $('stSuperadminClave');
  if (claveInput) claveInput.value = '';
  return true;
}

export function resetSistemaGestionState({ preserveDestroyedResult = false } = {}) {
  requestEpoch += 1;
  integrationsEpoch += 1;
  statusData = null;
  statusLoaded = false;
  lastStatusLoadedAt = 0;
  lastStatusApiBase = '';
  isLoading = false;
  loadError = '';
  isExecuting = false;
  integrationsState = null;
  integrationsLoaded = false;
  lastIntegrationsLoadedAt = 0;
  lastIntegrationsApiBase = '';
  isLoadingIntegrations = false;
  isUpdatingIntegrations = false;
  integrationsError = '';
  closeSystemTeardownModal({ force: true });
  if (!preserveDestroyedResult) {
    destroyedResult = null;
    partialResult = null;
  }
}

export async function handleConfirmTeardown() {
  if (!isSuperadmin()) return false;

  const confirmText = String($('stConfirmText')?.value ?? '').trim();
  const clave = String($('stSuperadminClave')?.value ?? '').trim();
  const expectedPhrase = getExpectedPhrase();

  if (confirmText !== expectedPhrase || !clave || isExecuting) {
    return false;
  }

  const epoch = requestEpoch;
  const targetEmail = getTargetEmail();
  isExecuting = true;
  setModalControlsDisabled(true);
  setModalStatus(
    `${renderIcon('refresh', 'icon-xs')} <span>Respaldando base de datos y sistema en Google Drive (${escapeHtml(targetEmail)})...</span>`,
    'is-running'
  );

  try {
    const result = await executeSystemBackupAndDestroy(store.apiBaseUrl, { confirmText, clave });
    if (epoch !== requestEpoch) {
      return false;
    }
    destroyedResult = result;
    isExecuting = false;
    closeSystemTeardownModal({ force: true });
    onSystemDestroyedHandler?.(result);
    renderSistemaGestion();
    showToast('Respaldo verificado y sistema desmantelado', 'check-circle');
    return true;
  } catch (err) {
    if (epoch !== requestEpoch) {
      return false;
    }
    isExecuting = false;

    if (err?.status === 401) {
      closeSystemTeardownModal({ force: true });
      onUnauthorizedHandler?.(err);
      return false;
    }

    const details = err?.details && typeof err.details === 'object' ? err.details : {};
    const partialFolderUrl = safeHttpsUrl(details?.backup?.folderUrl);

    if (err?.code === 'TEARDOWN_PARTIAL_FAILURE' || details?.destructiveStepReached === true) {
      const failedStep = String(details.failedStep || 'desconocido').trim();
      const baseMsg = String(err?.message || 'Fallo parcial durante la eliminación.').trim();
      const stepDetail = String(details.errorMessage || '').trim();
      const partialTeardown =
        details.partialTeardown && typeof details.partialTeardown === 'object'
          ? details.partialTeardown
          : {};
      const d1AlreadyDropped = Number(partialTeardown.d1DroppedTables ?? 0) > 0;

      partialResult = {
        failedStep,
        message: baseMsg,
        errorMessage: stepDetail,
        backup: details.backup && typeof details.backup === 'object' ? details.backup : {},
        partialTeardown,
      };
      renderSistemaGestion();

      const linkHtml = partialFolderUrl
        ? `<div class="teardown-partial-link">
            <a href="${escapeHtml(partialFolderUrl)}" target="_blank" rel="noopener noreferrer">
              ${renderIcon('folder-check', 'icon-xs')}
              <span>Abrir respaldo verificado en Google Drive</span>
            </a>
          </div>`
        : '';

      setModalStatus(
        `<div class="teardown-status-head">
          ${renderIcon('alert-triangle', 'icon-sm')}
          <strong>Fallo parcial después de verificar el respaldo (paso: ${escapeHtml(failedStep)})</strong>
        </div>
        <div>${escapeHtml(baseMsg)}${stepDetail ? ` — ${escapeHtml(stepDetail)}` : ''}</div>
        ${linkHtml}`,
        'is-partial'
      );
      setModalControlsDisabled(false);
      if (d1AlreadyDropped) {
        const confirmBtn = $('btnConfirmSystemTeardown');
        if (confirmBtn) confirmBtn.disabled = true;
      } else {
        syncConfirmButtonState();
      }
      return false;
    }

    if (details?.destructiveStepReached === false) {
      const errorMsg = String(
        err?.message || 'No se pudo completar el respaldo previo a la eliminación.'
      ).trim();
      setModalStatus(
        `<div class="teardown-status-head">
          ${renderIcon('alert-triangle', 'icon-sm')}
          <strong>No se eliminó ningún dato ni el despliegue.</strong>
        </div>
        <div>${escapeHtml(errorMsg)}</div>`,
        'is-error'
      );
      setModalControlsDisabled(false);
      syncConfirmButtonState();
      return false;
    }

    const ambiguousMsg = String(err?.message || '').trim();
    setModalStatus(
      `<div class="teardown-status-head">
        ${renderIcon('alert-triangle', 'icon-sm')}
        <strong>No se pudo confirmar si la operación completó o no. Verifica Google Drive y el estado del sistema antes de reintentar.</strong>
      </div>
      ${ambiguousMsg ? `<div>${escapeHtml(ambiguousMsg)}</div>` : ''}`,
      'is-partial'
    );
    setModalControlsDisabled(false);
    syncConfirmButtonState();
    return false;
  }
}

export function initSistemaGestion({
  getRole = null,
  onSystemDestroyed = null,
  onUnauthorized = null,
  onIntegrationsChanged = null,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onSystemDestroyedHandler =
    typeof onSystemDestroyed === 'function' ? onSystemDestroyed : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;
  onIntegrationsChangedHandler =
    typeof onIntegrationsChanged === 'function' ? onIntegrationsChanged : null;

  bindOnce($('gList'), 'click', (event) => {
    const integrationsRefreshBtn = event.target?.closest?.('[data-sistema-integrations-refresh]');
    if (integrationsRefreshBtn && !integrationsRefreshBtn.disabled) {
      return loadSistemaIntegrations();
    }

    const toggleAllBtn = event.target?.closest?.('[data-sistema-toggle-all]');
    if (toggleAllBtn && !toggleAllBtn.disabled) {
      const nextEnabled = toggleAllBtn.dataset?.sistemaToggleAll === 'enable';
      return handleToggleIntegrations({ enabled: nextEnabled });
    }

    const toggleServiceBtn = event.target?.closest?.('[data-sistema-toggle-service]');
    if (toggleServiceBtn && !toggleServiceBtn.disabled) {
      const serviceKey = String(toggleServiceBtn.dataset?.sistemaToggleService || '').trim().toLowerCase();
      const nextEnabled = toggleServiceBtn.dataset?.nextEnabled === '1';
      if (serviceKey) {
        return handleToggleIntegrations({ services: { [serviceKey]: nextEnabled } });
      }
    }

    const refreshBtn = event.target?.closest?.('[data-sistema-refresh]');
    if (refreshBtn && !refreshBtn.disabled) {
      return loadSistemaTeardownStatus();
    }

    const openBtn = event.target?.closest?.('[data-sistema-open-teardown]');
    if (openBtn && !openBtn.disabled) {
      openSystemTeardownModal();
    }
  });

  bindOnce($('btnCloseSystemTeardownModal'), 'click', () => {
    closeSystemTeardownModal();
  });
  bindOnce($('btnCancelSystemTeardown'), 'click', () => {
    closeSystemTeardownModal();
  });
  bindOnce($('stConfirmText'), 'input', syncConfirmButtonState);
  bindOnce($('stSuperadminClave'), 'input', syncConfirmButtonState);
  bindOnce($('btnConfirmSystemTeardown'), 'click', () => {
    return handleConfirmTeardown();
  });

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (
        event.key === 'Escape' &&
        $('systemTeardownModal')?.classList?.contains('show') &&
        !isExecuting
      ) {
        closeSystemTeardownModal();
      }
    });
  }
}
