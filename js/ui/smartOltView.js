import { SMARTOLT_POLL_INTERVAL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import {
  buildSmartOltStateMap,
  detectSmartOltStateChanges,
  filterNotifiableSmartOltChanges,
} from '../domain/smartOlt.js';
import { filterAllowedSmartOltChanges } from '../domain/notificationTargets.js';
import { fetchSmartOltStatus } from '../services/api.js';
import { createBackgroundInterval } from '../services/backgroundKeepAlive.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';
import {
  addSmartOltAlerts,
  dismissSmartOltAlert,
  renderNotificationCenter,
} from './notificationCenter.js';
import { notifySmartOltChangesPush } from './pushNotifications.js';
import { playNotificationSound } from './sound.js';

let snapshot = {
  hasData: false,
  stale: true,
  ageSeconds: null,
  agentHealth: { status: 'unknown' },
  data: null,
  collectedAt: null,
  receivedAt: null,
};

let lastSyncMs = 0;
let lastError = '';
let isLoading = false;
let isDisabled = false;
let disabledAt = null;
let disabledBy = null;
let hasBaseline = false;
let prevStateMap = {};
let mutedNotificationKeys = new Set();
let mutedKeysSyncedFromResponse = false;
let pollHandle = null;

let fetchStatusFn = fetchSmartOltStatus;
let activePollIntervalMs = SMARTOLT_POLL_INTERVAL_MS;
let onNavigateToSmartOltFn = null;
let onDataUpdatedFn = null;
let playSoundFn = playNotificationSound;
let notifyChangesPushFn = notifySmartOltChangesPush;

export function getSmartOltSnapshot() {
  return {
    ...snapshot,
    lastError,
    isLoading,
    disabled: isDisabled,
    disabledAt,
    disabledBy,
  };
}

/**
 * Updates the locally cached set of muted SmartOLT notification keys.
 */
export function setSmartOltMutedNotificationKeys(keys = []) {
  mutedNotificationKeys = new Set(
    Array.isArray(keys) ? keys.map((k) => String(k ?? '').trim()).filter(Boolean) : []
  );
  mutedKeysSyncedFromResponse = false;
}

/**
 * Updates the local paused state for SmartOLT (e.g. right after a superadmin toggle).
 */
export function setSmartOltIntegrationDisabled({
  disabled,
  disabledAt: at = null,
  disabledBy: by = null,
} = {}) {
  isDisabled = Boolean(disabled);
  disabledAt = isDisabled ? at ?? null : null;
  disabledBy = isDisabled ? by ?? null : null;
  if (isDisabled) {
    snapshot = {
      hasData: false,
      stale: false,
      ageSeconds: null,
      agentHealth: {
        status: 'disabled',
        reason: 'Desactivado temporalmente',
      },
      data: null,
      collectedAt: null,
      receivedAt: null,
    };
    lastError = '';
    hasBaseline = false;
    prevStateMap = {};
    lastSyncMs = Date.now();
  }
  renderSmartOltView();
  onDataUpdatedFn?.();
}

let boundElements = new WeakSet();
let boundDocuments = new WeakSet();
let boundWindows = new WeakSet();

function cleanStr(value) {
  return String(value ?? '').trim();
}

function toInt(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : fallback;
}

function getStatusPillClass(statusCode) {
  const code = cleanStr(statusCode).toLowerCase();
  if (code === 'online') return 'finalizacion';
  if (code === 'power_fail') return 'inicio';
  if (code === 'los' || code === 'offline') return 'danger';
  return 'actualizacion';
}

function getInfraCardStateClass(statusCode) {
  const code = cleanStr(statusCode).toLowerCase();
  if (code === 'los' || code === 'offline') return ' is-offline';
  if (code === 'power_fail') return ' is-warn';
  if (code === 'disabled' || code === 'unknown') return ' is-muted';
  return '';
}

function renderStatusPill(statusCode, statusLabel, fallbackLabel = 'Desconocido') {
  const pillClass = getStatusPillClass(statusCode);
  const label = escapeHtml(cleanStr(statusLabel) || fallbackLabel);
  return `<span class="status-pill ${pillClass}">
    <span class="status-dot"></span>
    <span>${label}</span>
  </span>`;
}

function resolveAgentBadgeState() {
  if (isDisabled) {
    return { cls: 'is-neutral', text: 'Desactivado temporalmente' };
  }
  const healthStatus = cleanStr(snapshot.agentHealth?.status).toLowerCase();
  if (healthStatus === 'circuit_open') {
    return { cls: 'is-danger', text: 'Protección IPS activa' };
  }
  if (!snapshot.hasData || !snapshot.data) {
    return { cls: 'is-neutral', text: 'Esperando agente local' };
  }
  if (snapshot.stale) {
    const mins =
      snapshot.ageSeconds !== null && Number.isFinite(snapshot.ageSeconds)
        ? Math.max(1, Math.floor(snapshot.ageSeconds / 60))
        : null;
    return {
      cls: 'is-warn',
      text: mins !== null ? `Desactualizado (hace ${mins} min)` : 'Desactualizado',
    };
  }
  if (healthStatus === 'ok') {
    return { cls: 'is-live', text: 'En vivo' };
  }
  return { cls: 'is-danger', text: 'Error en agente' };
}

function renderAgentStatusBar() {
  const badge = $('smartoltAgentBadge');
  if (badge) {
    const state = resolveAgentBadgeState();
    badge.className = `smartolt-agent-badge ${state.cls}`;
    badge.textContent = state.text;
  }

  const updatedEl = $('smartoltUpdatedAt');
  if (!updatedEl) return;

  if (isDisabled) {
    updatedEl.textContent = 'SmartOLT desactivado temporalmente';
    return;
  }

  if (isLoading && !snapshot.hasData) {
    updatedEl.textContent = 'Consultando SmartOLT…';
    return;
  }

  if (!snapshot.hasData) {
    updatedEl.textContent = lastError
      ? 'Sin sincronizar con SmartOLT'
      : 'Sin lecturas del agente local';
    return;
  }

  const ts = snapshot.collectedAt || snapshot.receivedAt;
  const parsed = ts ? Date.parse(ts) : NaN;
  const timeLabel = Number.isFinite(parsed)
    ? new Date(parsed).toLocaleTimeString('es-VE')
    : cleanStr(ts) || '—';
  updatedEl.textContent = `Actualizado ${timeLabel} (auto cada 60s)`;
}

function renderBanner() {
  const banner = $('smartoltBanner');
  if (!banner) return;

  if (isDisabled) {
    const atLine = disabledAt ? ` (${escapeHtml(disabledAt)})` : '';
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('lock', 'icon-sm')}<span><b>SmartOLT desactivado temporalmente:</b> la recepción e ingestión de datos fue pausada temporalmente${atLine} hasta nuevo aviso.</span></span>`;
    return;
  }

  const healthStatus = cleanStr(snapshot.agentHealth?.status).toLowerCase();
  const retryBtn = `<button type="button" class="btn-action btn-update" data-action="smartolt-refresh">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;

  if (healthStatus === 'circuit_open') {
    const reason = cleanStr(snapshot.agentHealth?.reason);
    const detail = reason ? ` (${escapeHtml(reason)})` : '';
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>Protección IPS activa en agente SmartOLT${detail}:</b> las consultas al panel fueron pausadas temporalmente para proteger la sesión.</span></span>${retryBtn}`;
    return;
  }

  if (lastError) {
    const suffix = snapshot.hasData ? ' Mostrando la última lectura sincronizada.' : '';
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>No se pudo consultar SmartOLT:</b> ${escapeHtml(lastError)}.${suffix}</span></span>${retryBtn}`;
    return;
  }

  const agentErrorDetail = cleanStr(snapshot.agentHealth?.lastError || snapshot.agentHealth?.reason);
  if (healthStatus === 'error' && agentErrorDetail) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>Aviso del agente SmartOLT:</b> ${escapeHtml(agentErrorDetail)}</span></span>${retryBtn}`;
    return;
  }

  banner.className = 'banner';
  banner.innerHTML = '';
}

function isOnlineItem(item) {
  return cleanStr(item?.statusCode).toLowerCase() === 'online';
}

function renderKpis(olts, hubs, sectoriales) {
  const container = $('smartoltKpis');
  if (!container) return;

  const totalOlts = olts.length;
  const oltsOnline = olts.filter(isOnlineItem).length;
  const totalHubs = hubs.length;
  const hubsOnline = hubs.filter(isOnlineItem).length;
  const totalSectoriales = sectoriales.length;
  const sectorialesOnline = sectoriales.filter(isOnlineItem).length;
  const totalEquipos = totalOlts + totalHubs + totalSectoriales;
  const equiposOnline = oltsOnline + hubsOnline + sectorialesOnline;

  const cards = [
    {
      icon: 'activity',
      dark: false,
      value: `${equiposOnline}/${totalEquipos}`,
      label: 'Equipos',
    },
    {
      icon: 'server',
      dark: false,
      value: `${oltsOnline}/${totalOlts}`,
      label: 'OLTs Online',
    },
    {
      icon: 'check-circle',
      dark: false,
      value: `${hubsOnline}/${totalHubs}`,
      label: 'HUBs',
    },
    {
      icon: 'shield',
      dark: false,
      value: `${sectorialesOnline}/${totalSectoriales}`,
      label: 'Sectoriales',
    },
  ];

  container.innerHTML = cards
    .map(
      (card) => `<div class="kpi-card smartolt-kpi-card">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
        </div>
        <div class="kpi-value">${escapeHtml(String(card.value))}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </div>`
    )
    .join('');
}

function renderOltsSection(olts) {
  const subtitle = $('smartoltOltsSubtitle');
  if (subtitle) {
    subtitle.textContent = `${olts.length} OLTs`;
  }

  const container = $('smartoltOltsList');
  if (!container) return;

  if (!snapshot.hasData) {
    const msg = isDisabled
      ? 'SmartOLT desactivado temporalmente.'
      : isLoading
        ? 'Consultando OLTs en SmartOLT…'
        : 'Esperando datos del agente local.';
    container.innerHTML = `<div class="empty">${escapeHtml(msg)}</div>`;
    return;
  }

  if (olts.length === 0) {
    container.innerHTML = '<div class="empty">Sin OLTs para mostrar.</div>';
    return;
  }

  const rows = olts
    .map((olt) => {
      return `<tr data-olt-key="${escapeHtml(olt?.key || '')}">
        <td data-label="Nombre"><span class="adminolt-olt-name">${escapeHtml(olt?.name || '—')}</span></td>
        <td data-label="Estado">${renderStatusPill(olt?.statusCode, olt?.statusLabel, 'Desconocido')}</td>
        <td data-label="ONUs"><span class="adminolt-onus-count">${escapeHtml(String(toInt(olt?.totalOnus, 0)))}</span></td>
      </tr>`;
    })
    .join('');

  container.innerHTML = `<div class="adminolt-table-wrap">
    <table class="adminolt-table smartolt-table">
      <thead>
        <tr>
          <th>Nombre</th>
          <th>Estado</th>
          <th>ONUs</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function formatStatusDuration(item, nowMs = Date.now()) {
  const agoRaw = cleanStr(item?.lastStatusChangeAgo);
  if (agoRaw) {
    const cleaned = agoRaw.replace(/\s+hace$/i, '').replace(/^hace\s+/i, '').trim();
    if (cleaned) return cleaned;
  }

  const changeRaw = cleanStr(item?.lastStatusChange);
  if (changeRaw) {
    const isoCandidate = changeRaw.replace(' ', 'T').replace(/(\.\d{3})\d+$/, '$1');
    const parsedMs = Date.parse(isoCandidate);
    if (Number.isFinite(parsedMs)) {
      const diffMins = Math.max(0, Math.floor((nowMs - parsedMs) / 60_000));
      const days = Math.floor(diffMins / 1440);
      const hours = Math.floor((diffMins % 1440) / 60);
      const mins = diffMins % 60;
      if (days > 0) return `${days}d ${hours}h`;
      if (hours > 0) return `${hours}h ${mins}m`;
      return `${mins}m`;
    }
  }

  return '—';
}

function renderInfraSection({ subtitleId, listId, label, items }) {
  const subtitle = $(subtitleId);
  if (subtitle) {
    subtitle.textContent = `${items.length} ${label}`;
  }

  const container = $(listId);
  if (!container) return;

  if (!snapshot.hasData) {
    const msg = isDisabled
      ? 'SmartOLT desactivado temporalmente.'
      : isLoading
        ? `Consultando ${label}…`
        : 'Esperando datos del agente local.';
    container.innerHTML = `<div class="empty">${escapeHtml(msg)}</div>`;
    return;
  }

  if (items.length === 0) {
    container.innerHTML = `<div class="empty">${escapeHtml(`Sin ${label} para mostrar.`)}</div>`;
    return;
  }

  const cards = items
    .map((item) => {
      const stateCls = getInfraCardStateClass(item?.statusCode);
      const displayName = escapeHtml(item?.displayName || item?.sourceName || label);
      const online = isOnlineItem(item);
      const duration = formatStatusDuration(item);
      const durationLabel = online ? 'Tiempo activo' : 'Tiempo de desconexión';

      return `<div class="adminolt-hub-card smartolt-infra-card${stateCls}" data-infra-key="${escapeHtml(item?.key || '')}">
        <div class="adminolt-hub-top">
          <div class="adminolt-hub-name">${displayName}</div>
          ${renderStatusPill(item?.statusCode, item?.statusLabel, 'No encontrado')}
        </div>
        <div class="adminolt-hub-meta">
          <span class="smartolt-uptime-line${online ? '' : ' is-disconnected'}">${durationLabel}: <b>${escapeHtml(duration)}</b></span>
        </div>
      </div>`;
    })
    .join('');

  container.innerHTML = `<div class="smartolt-infra-grid">${cards}</div>`;
}

function renderCollapsibleAlert({ cardId, alertId, items, title, tone = 'is-warn' }) {
  const cardEl = $(cardId);
  const alertEl = $(alertId);
  const safeItems = Array.isArray(items) ? items : [];
  const nextTone = tone === 'is-danger' ? 'is-danger' : 'is-warn';
  const otherTone = nextTone === 'is-danger' ? 'is-warn' : 'is-danger';

  if (safeItems.length === 0) {
    if (cardEl) {
      cardEl.classList.remove('has-alert', 'is-warn', 'is-danger');
    }
    if (alertEl) {
      alertEl.classList.remove('is-active', 'is-warn', 'is-danger');
      alertEl.innerHTML = '';
    }
    return;
  }

  let since = '';
  for (const item of safeItems) {
    const candidate = cleanStr(item?.sinceLabel) || cleanStr(item?.sinceTitle);
    if (candidate) {
      since = candidate;
      break;
    }
  }

  if (cardEl) {
    cardEl.classList.add('has-alert', nextTone);
    cardEl.classList.remove(otherTone);
  }
  if (alertEl) {
    alertEl.classList.add('is-active', nextTone);
    alertEl.classList.remove(otherTone);
    alertEl.innerHTML = `<div class="smartolt-collapse-alert-title">
        <span class="smartolt-ring-dot" aria-hidden="true"></span>
        <span>${escapeHtml(title)}</span>
      </div>
      ${since ? `<div class="smartolt-collapse-alert-since">Desde: ${escapeHtml(since)}</div>` : ''}`;
  }
}

function renderVipSection(vipAffected, hiddenVipCount) {
  renderCollapsibleAlert({
    cardId: 'smartoltVipCard',
    alertId: 'smartoltVipAlert',
    items: vipAffected,
    title: 'VIP afectados',
    tone: 'is-danger',
  });

  const subtitle = $('smartoltVipSubtitle');
  if (subtitle) {
    subtitle.textContent = `${vipAffected.length} alerta(s)`;
  }

  const container = $('smartoltVipList');
  if (!container) return;

  const hiddenHint =
    hiddenVipCount > 0
      ? `<div class="smartolt-hint">${escapeHtml(`${hiddenVipCount} VIP(s) ya se muestran en sus secciones principales.`)}</div>`
      : '';

  if (vipAffected.length === 0) {
    container.innerHTML = `${hiddenHint}<div class="empty">Sin VIP afectados adicionales</div>`;
    return;
  }

  const rows = vipAffected
    .map((vip) => {
      const location = [
        cleanStr(vip?.oltName),
        vip?.board !== '' && vip?.port !== '' ? `${vip.board}/${vip.port}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const since = cleanStr(vip?.sinceLabel || vip?.sinceTitle) || '—';
      return `<div class="smartolt-incident-item">
        <div class="smartolt-incident-top">
          <span class="smartolt-incident-title">${escapeHtml(vip?.name || 'ONU VIP')}</span>
          ${renderStatusPill(vip?.statusCode, vip?.statusLabel, 'Afectado')}
        </div>
        <div class="smartolt-incident-meta">
          <span>${escapeHtml(location || 'Sin OLT')}</span>
          <span>Desde: ${escapeHtml(since)}</span>
        </div>
      </div>`;
    })
    .join('');

  container.innerHTML = `${hiddenHint}<div class="smartolt-incident-list">${rows}</div>`;
}

function renderSignalsSection(signalVariations) {
  renderCollapsibleAlert({
    cardId: 'smartoltSignalsCard',
    alertId: 'smartoltSignalsAlert',
    items: signalVariations,
    title: 'Variaciones de señal',
    tone: 'is-warn',
  });

  const subtitle = $('smartoltSignalsSubtitle');
  if (subtitle) {
    subtitle.textContent = `${signalVariations.length} variación(es)`;
  }

  const container = $('smartoltSignalsList');
  if (!container) return;

  if (signalVariations.length === 0) {
    container.innerHTML = '<div class="empty">Las señales ópticas son estables.</div>';
    return;
  }

  const rows = signalVariations
    .map((sig) => {
      const location = [
        cleanStr(sig?.oltName),
        sig?.board !== '' && sig?.port !== '' ? `${sig.board}/${sig.port}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `<div class="smartolt-incident-item">
        <div class="smartolt-incident-top">
          <span class="smartolt-incident-title">${escapeHtml(sig?.name || 'Degradación')}</span>
          ${sig?.detail ? `<span class="smartolt-metric-chip">${escapeHtml(sig.detail)}</span>` : ''}
        </div>
        <div class="smartolt-incident-meta">
          <span>${escapeHtml(location || 'Sin OLT')}</span>
          ${sig?.sinceLabel ? `<span>Desde: ${escapeHtml(sig.sinceLabel)}</span>` : ''}
        </div>
      </div>`;
    })
    .join('');

  container.innerHTML = `<div class="smartolt-incident-list">${rows}</div>`;
}

function renderPonOutageSection({ subtitleId, listId, cardId, alertId, alertTitle, alertTone }, items) {
  renderCollapsibleAlert({
    cardId,
    alertId,
    items,
    title: alertTitle,
    tone: alertTone,
  });

  const subtitle = $(subtitleId);
  if (subtitle) {
    subtitle.textContent = `${items.length} PON(s)`;
  }

  const container = $(listId);
  if (!container) return;

  if (items.length === 0) {
    container.innerHTML = '<div class="empty">Sin alertas activas.</div>';
    return;
  }

  const rows = items
    .map((item) => {
      const portLabel =
        cleanStr(item?.board) !== '' && cleanStr(item?.port) !== ''
          ? `${item.board}/${item.port}`
          : cleanStr(item?.board || item?.port);
      const header = [cleanStr(item?.oltName) || 'OLT', portLabel ? `PON ${portLabel}` : '']
        .filter(Boolean)
        .join(' · ');
      const totalOnus = toInt(item?.totalOnus, 0);
      const affected =
        item?.affectedOnus !== null && item?.affectedOnus !== undefined
          ? `${toInt(item.affectedOnus, 0)}/${totalOnus} ONUs`
          : `${totalOnus} ONUs`;
      const pct =
        item?.affectedPercent !== null &&
        item?.affectedPercent !== undefined &&
        Number.isFinite(Number(item.affectedPercent))
          ? ` (${Number(item.affectedPercent)}%)`
          : '';
      const vips = Array.isArray(item?.vips) ? item.vips.filter(Boolean) : [];
      const vipBadge =
        vips.length > 0
          ? `<div class="smartolt-incident-vips">VIP: ${vips.map((v) => escapeHtml(v)).join(', ')}</div>`
          : '';

      return `<div class="smartolt-incident-item">
        <div class="smartolt-incident-top">
          <span class="smartolt-incident-title">${escapeHtml(header)}</span>
          <span class="smartolt-metric-chip">${escapeHtml(`${affected}${pct}`)}</span>
        </div>
        <div class="smartolt-incident-meta">
          <span>${escapeHtml(item?.zoneName || 'Sin zona')}</span>
          <span>Desde: ${escapeHtml(item?.sinceLabel || item?.sinceTitle || '—')}</span>
        </div>
        ${vipBadge}
      </div>`;
    })
    .join('');

  container.innerHTML = `<div class="smartolt-incident-list">${rows}</div>`;
}

/**
 * Renders the SmartOLT agent status bar, KPI strip, and all 9 monitoring sections.
 */
export function renderSmartOltView() {
  renderAgentStatusBar();
  renderBanner();

  const data = snapshot.hasData && snapshot.data ? snapshot.data : null;
  const olts = Array.isArray(data?.olts) ? data.olts : [];
  const hubs = Array.isArray(data?.hubs) ? data.hubs : [];
  const sectoriales = Array.isArray(data?.sectoriales) ? data.sectoriales : [];
  const sections = data?.sections && typeof data.sections === 'object' ? data.sections : {};

  renderKpis(olts, hubs, sectoriales);

  renderOltsSection(olts);
  renderInfraSection({
    subtitleId: 'smartoltHubsSubtitle',
    listId: 'smartoltHubsList',
    label: 'HUBs',
    items: hubs,
  });
  renderInfraSection({
    subtitleId: 'smartoltSectorialesSubtitle',
    listId: 'smartoltSectorialesList',
    label: 'Sectoriales',
    items: sectoriales,
  });

  const vipAffected = Array.isArray(sections.vipAffected) ? sections.vipAffected : [];
  const hiddenVipCount = toInt(sections.hiddenVipCount, 0);
  renderVipSection(vipAffected, hiddenVipCount);

  const signalVariations = Array.isArray(sections.signalVariations)
    ? sections.signalVariations
    : [];
  renderSignalsSection(signalVariations);

  renderPonOutageSection(
    {
      subtitleId: 'smartoltPartialLosSubtitle',
      listId: 'smartoltPartialLosList',
      cardId: 'smartoltPartialLosCard',
      alertId: 'smartoltPartialLosAlert',
      alertTitle: 'LOS Parcial',
      alertTone: 'is-warn',
    },
    Array.isArray(sections.partialLos) ? sections.partialLos : []
  );
  renderPonOutageSection(
    {
      subtitleId: 'smartoltFullLosSubtitle',
      listId: 'smartoltFullLosList',
      cardId: 'smartoltFullLosCard',
      alertId: 'smartoltFullLosAlert',
      alertTitle: 'LOS Total',
      alertTone: 'is-danger',
    },
    Array.isArray(sections.fullLos) ? sections.fullLos : []
  );
  renderPonOutageSection(
    {
      subtitleId: 'smartoltPowerSubtitle',
      listId: 'smartoltPowerList',
      cardId: 'smartoltPowerCard',
      alertId: 'smartoltPowerAlert',
      alertTitle: 'Fallo de energía',
      alertTone: 'is-warn',
    },
    Array.isArray(sections.powerFail) ? sections.powerFail : []
  );
  renderPonOutageSection(
    {
      subtitleId: 'smartoltOfflineSubtitle',
      listId: 'smartoltOfflineList',
      cardId: 'smartoltOfflineCard',
      alertId: 'smartoltOfflineAlert',
      alertTitle: 'Offline',
      alertTone: 'is-danger',
    },
    Array.isArray(sections.offline) ? sections.offline : []
  );
}

function isSmartOltLosKind(kind) {
  return kind === 'los' || kind === 'partial_los';
}

function trackSmartOltStateChanges(data) {
  if (!hasBaseline) {
    hasBaseline = true;
    prevStateMap = buildSmartOltStateMap(data);
    renderNotificationCenter();
    return;
  }

  const rawChanges = detectSmartOltStateChanges(prevStateMap, data);
  const notifiableChanges = filterNotifiableSmartOltChanges(rawChanges);
  const changes = filterAllowedSmartOltChanges(notifiableChanges, mutedNotificationKeys);
  prevStateMap = buildSmartOltStateMap(data, prevStateMap);

  if (changes.length > 0) {
    addSmartOltAlerts(changes);
    void playSoundFn();
    void notifyChangesPushFn(changes);

    const first = changes[0];
    let message;
    if (changes.length === 1) {
      if (isSmartOltLosKind(first.kind)) {
        const label = first.nextStatusLabel || (first.kind === 'los' ? 'LOS Total' : 'LOS Parcial');
        message = `SmartOLT · ${label}: ${first.name}`;
      } else {
        message = `SmartOLT · ${first.name}: ${first.prevStatusLabel} → ${first.nextStatusLabel}`;
      }
    } else {
      message = `SmartOLT · ${changes.length} alertas de estado`;
    }

    const isCritical =
      isSmartOltLosKind(first.kind) ||
      first.nextStatusCode === 'offline' ||
      first.nextStatusCode === 'los';
    showToast(message, isCritical ? 'alert-triangle' : 'bell');
    return;
  }

  renderNotificationCenter();
}

function setRefreshButtonBusy(busy) {
  const btn = $('btnSmartoltRefresh');
  if (!btn) return;
  btn.disabled = busy;
}

/**
 * Fetches persisted SmartOLT snapshot from GET /smartolt/status and re-renders the view.
 */
export async function refreshSmartOltView({ manual = false } = {}) {
  if (isLoading) return false;

  isLoading = true;
  setRefreshButtonBusy(true);
  renderAgentStatusBar();
  if (!snapshot.hasData) {
    onDataUpdatedFn?.();
  }

  try {
    const res = await fetchStatusFn(store.apiBaseUrl);
    if (res?.disabled === true) {
      isDisabled = true;
      disabledAt = res?.disabledAt ?? null;
      disabledBy = res?.disabledBy ?? null;
      snapshot = {
        hasData: false,
        stale: false,
        ageSeconds: null,
        agentHealth:
          res?.agentHealth && typeof res.agentHealth === 'object'
            ? res.agentHealth
            : { status: 'disabled', reason: 'Desactivado temporalmente' },
        data: null,
        collectedAt: null,
        receivedAt: null,
      };
      lastSyncMs = Date.now();
      lastError = '';
      hasBaseline = false;
      prevStateMap = {};
      isLoading = false;
      renderSmartOltView();
      onDataUpdatedFn?.();
      if (manual) {
        showToast('SmartOLT está desactivado temporalmente', 'lock');
      }
      return true;
    }
    isDisabled = false;
    disabledAt = null;
    disabledBy = null;
    if (Array.isArray(res?.mutedNotificationKeys)) {
      mutedNotificationKeys = new Set(
        res.mutedNotificationKeys.map((k) => String(k ?? '').trim()).filter(Boolean)
      );
      mutedKeysSyncedFromResponse = true;
    } else if (mutedKeysSyncedFromResponse) {
      mutedNotificationKeys.clear();
      mutedKeysSyncedFromResponse = false;
    }
    snapshot = {
      hasData: Boolean(res?.hasData && res?.data),
      stale: res?.stale !== undefined ? Boolean(res.stale) : true,
      ageSeconds:
        res?.ageSeconds !== null &&
        res?.ageSeconds !== undefined &&
        Number.isFinite(Number(res.ageSeconds))
          ? Number(res.ageSeconds)
          : null,
      agentHealth:
        res?.agentHealth && typeof res.agentHealth === 'object'
          ? res.agentHealth
          : { status: 'unknown' },
      data: res?.data && typeof res.data === 'object' ? res.data : null,
      collectedAt: res?.collectedAt ?? null,
      receivedAt: res?.receivedAt ?? null,
    };
    lastSyncMs = Date.now();
    lastError = '';
    isLoading = false;

    if (snapshot.hasData && snapshot.data) {
      trackSmartOltStateChanges(snapshot.data);
    }
    renderSmartOltView();
    onDataUpdatedFn?.();

    if (manual) {
      showToast('SmartOLT actualizado', 'check-circle');
    }
    return true;
  } catch (err) {
    lastError =
      err instanceof Error && err.message ? err.message : 'Error al consultar SmartOLT';
    isLoading = false;
    renderSmartOltView();
    onDataUpdatedFn?.();
    if (manual) {
      showToast(lastError, 'alert-triangle');
    }
    return false;
  } finally {
    isLoading = false;
    setRefreshButtonBusy(false);
    renderAgentStatusBar();
  }
}

/**
 * Stops the background Web Worker polling timer for SmartOLT.
 */
export function stopSmartOltPolling() {
  if (pollHandle !== null) {
    pollHandle.stop();
    pollHandle = null;
  }
}

/**
 * Starts background Web Worker polling for SmartOLT at SMARTOLT_POLL_INTERVAL_MS.
 */
export function startSmartOltPolling() {
  const stale = lastSyncMs === 0 || Date.now() - lastSyncMs >= activePollIntervalMs;
  if (stale && !isLoading) {
    void refreshSmartOltView({ manual: false });
  } else {
    renderSmartOltView();
  }

  if (pollHandle === null) {
    pollHandle = createBackgroundInterval(() => {
      if (!isLoading) {
        void refreshSmartOltView({ manual: false });
      }
    }, activePollIntervalMs);
  }
}

/**
 * Resets all SmartOLT view state, polling timers, and dependency overrides (used in tests).
 */
export function resetSmartOltViewState() {
  stopSmartOltPolling();
  snapshot = {
    hasData: false,
    stale: true,
    ageSeconds: null,
    agentHealth: { status: 'unknown' },
    data: null,
    collectedAt: null,
    receivedAt: null,
  };
  lastSyncMs = 0;
  lastError = '';
  isLoading = false;
  isDisabled = false;
  disabledAt = null;
  disabledBy = null;
  hasBaseline = false;
  prevStateMap = {};
  mutedNotificationKeys = new Set();
  mutedKeysSyncedFromResponse = false;
  fetchStatusFn = fetchSmartOltStatus;
  activePollIntervalMs = SMARTOLT_POLL_INTERVAL_MS;
  onNavigateToSmartOltFn = null;
  onDataUpdatedFn = null;
  playSoundFn = playNotificationSound;
  notifyChangesPushFn = notifySmartOltChangesPush;
  boundElements = new WeakSet();
}

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

/**
 * Initializes SmartOLT DOM bindings, notification center click handling, and visibility/network catch-up listeners.
 */
export function initSmartOltView({
  fetchStatusImpl = fetchSmartOltStatus,
  pollIntervalMs = SMARTOLT_POLL_INTERVAL_MS,
  onNavigateToSmartOlt = null,
  onDataUpdated = null,
  playSoundImpl = playNotificationSound,
  notifyChangesPushImpl = notifySmartOltChangesPush,
} = {}) {
  fetchStatusFn = fetchStatusImpl;
  activePollIntervalMs =
    Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : SMARTOLT_POLL_INTERVAL_MS;
  onNavigateToSmartOltFn =
    typeof onNavigateToSmartOlt === 'function' ? onNavigateToSmartOlt : null;
  onDataUpdatedFn = typeof onDataUpdated === 'function' ? onDataUpdated : null;
  playSoundFn = typeof playSoundImpl === 'function' ? playSoundImpl : playNotificationSound;
  notifyChangesPushFn =
    typeof notifyChangesPushImpl === 'function' ? notifyChangesPushImpl : notifySmartOltChangesPush;

  bindOnce($('btnSmartoltRefresh'), 'click', () => {
    void refreshSmartOltView({ manual: true });
  });

  bindOnce($('smartoltBanner'), 'click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'smartolt-refresh') {
      void refreshSmartOltView({ manual: true });
    }
  });

  bindOnce($('nocNotifList'), 'click', (event) => {
    const item = event.target.closest('[data-notif-smartolt]');
    if (!item) return;
    dismissSmartOltAlert(item.dataset.notifSmartolt);
    $('nocNotifPanel')?.classList.remove('show');
    $('btnNocNotif')?.setAttribute('aria-expanded', 'false');
    onNavigateToSmartOltFn?.();
  });

  if (typeof document !== 'undefined' && !boundDocuments.has(document)) {
    boundDocuments.add(document);
    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState !== 'hidden' &&
        pollHandle !== null &&
        !isLoading &&
        Date.now() - lastSyncMs >= activePollIntervalMs
      ) {
        void refreshSmartOltView({ manual: false });
      }
    });
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    !boundWindows.has(window)
  ) {
    boundWindows.add(window);
    window.addEventListener('online', () => {
      if (pollHandle !== null && !isLoading) {
        void refreshSmartOltView({ manual: false });
      }
    });
  }
}
