import { SMARTOLT_POLL_INTERVAL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import { fetchSmartOltStatus } from '../services/api.js';
import { createBackgroundInterval } from '../services/backgroundKeepAlive.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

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
let pollHandle = null;

let statusFilter = '';
let searchQuery = '';

let fetchStatusFn = fetchSmartOltStatus;
let activePollIntervalMs = SMARTOLT_POLL_INTERVAL_MS;

let boundElements = new WeakSet();
let boundDocuments = new WeakSet();
let boundWindows = new WeakSet();

function cleanStr(value) {
  return String(value ?? '').trim();
}

function normalizeSearchToken(value) {
  return cleanStr(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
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

function extractKpiNumbers(data) {
  const onu = data?.onuStats && typeof data.onuStats === 'object' ? data.onuStats : {};
  const kpis = data?.kpis && typeof data.kpis === 'object' ? data.kpis : {};

  const online = toInt(onu.online ?? kpis.online, 0);
  const powerFail = toInt(onu.powerFail ?? kpis.powerFail, 0);
  const los = toInt(onu.los ?? kpis.los, 0);
  const offline = toInt(onu.offline ?? kpis.offline, 0);
  const totalOffline = toInt(onu.totalOffline ?? kpis.totalOffline, powerFail + los + offline);
  const disabled = toInt(onu.disabled ?? kpis.disabled, 0);
  const waitingAuth = toInt(onu.waitingAuth ?? kpis.waitingAuth, 0);
  const signalCritical = toInt(onu.signalCritical ?? kpis.signalCritical, 0);
  const signalWarning = toInt(onu.signalWarning ?? kpis.signalWarning, 0);
  const totalSignalLow = toInt(
    onu.totalSignalLow ?? kpis.totalSignalLow,
    signalCritical + signalWarning
  );

  return {
    online,
    powerFail,
    los,
    offline,
    totalOffline,
    disabled,
    waitingAuth,
    signalCritical,
    signalWarning,
    totalSignalLow,
  };
}

function renderKpis(data) {
  const container = $('smartoltKpis');
  if (!container) return;

  const stats = extractKpiNumbers(data);
  const cards = [
    {
      icon: 'check-circle',
      dark: false,
      value: stats.online,
      label: 'En línea',
      sub: '',
    },
    {
      icon: 'alert-triangle',
      dark: true,
      value: stats.totalOffline,
      label: 'Desconectadas',
      sub: `Power fail: ${stats.powerFail} · LoS: ${stats.los} · Offline: ${stats.offline}`,
    },
    {
      icon: 'shield',
      dark: false,
      value: stats.disabled,
      label: 'Deshabilitadas',
      sub: '',
    },
    {
      icon: 'clock',
      dark: false,
      value: stats.waitingAuth,
      label: 'Sin autorizar',
      sub: '',
    },
    {
      icon: 'activity',
      dark: false,
      value: stats.totalSignalLow,
      label: 'Señales bajas',
      sub: `Críticas: ${stats.signalCritical} · Advertencia: ${stats.signalWarning}`,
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
        ${card.sub ? `<div class="smartolt-kpi-sub">${escapeHtml(card.sub)}</div>` : ''}
      </div>`
    )
    .join('');
}

function matchesFilter(item, fields) {
  const statusCode = cleanStr(item?.statusCode).toLowerCase() || 'unknown';
  if (statusFilter === 'online' && statusCode !== 'online') return false;
  if (statusFilter === 'offline' && statusCode === 'online') return false;

  const query = normalizeSearchToken(searchQuery);
  if (!query) return true;
  return fields.some((field) => normalizeSearchToken(field).includes(query));
}

function syncFilterChips(olts, hubs, sectoriales) {
  const allItems = [...olts, ...hubs, ...sectoriales];
  const onlineCount = allItems.filter(
    (item) => cleanStr(item?.statusCode).toLowerCase() === 'online'
  ).length;
  const offlineCount = allItems.length - onlineCount;
  const counts = {
    '': allItems.length,
    online: onlineCount,
    offline: offlineCount,
  };

  document.querySelectorAll('#smartoltChips .filter-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.smartoltStatus || '') === statusFilter);
  });
  document.querySelectorAll('#smartoltChips [data-smartolt-count]').forEach((el) => {
    const key = el.dataset.smartoltCount ?? '';
    el.textContent = String(counts[key] ?? 0);
  });
}

function renderOltsSection(olts, filteredOlts) {
  const subtitle = $('smartoltOltsSubtitle');
  if (subtitle) {
    subtitle.textContent = `${filteredOlts.length} de ${olts.length} OLTs`;
  }

  const container = $('smartoltOltsList');
  if (!container) return;

  if (!snapshot.hasData) {
    container.innerHTML = `<div class="empty">${escapeHtml(isLoading ? 'Consultando OLTs en SmartOLT…' : 'Esperando datos del agente local.')}</div>`;
    return;
  }

  if (filteredOlts.length === 0) {
    container.innerHTML = '<div class="empty">Sin OLTs para mostrar con los filtros actuales.</div>';
    return;
  }

  const rows = filteredOlts
    .map((olt) => {
      const pingDetail = cleanStr(olt?.pingDetail || olt?.ping || olt?.uptime) || '—';
      return `<tr data-olt-key="${escapeHtml(olt?.key || '')}">
        <td data-label="Nombre"><span class="adminolt-olt-name">${escapeHtml(olt?.name || '—')}</span></td>
        <td data-label="Estado">${renderStatusPill(olt?.statusCode, olt?.statusLabel, 'Desconocido')}</td>
        <td data-label="ONUs"><span class="adminolt-onus-count">${escapeHtml(String(toInt(olt?.totalOnus, 0)))}</span></td>
        <td data-label="Detalle de ping"><span class="adminolt-uptime">${escapeHtml(pingDetail)}</span></td>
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
          <th>Detalle de ping</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function renderInfraSection({ subtitleId, listId, label, items, filteredItems }) {
  const subtitle = $(subtitleId);
  if (subtitle) {
    subtitle.textContent = `${filteredItems.length} de ${items.length} ${label}`;
  }

  const container = $(listId);
  if (!container) return;

  if (!snapshot.hasData) {
    container.innerHTML = `<div class="empty">${escapeHtml(isLoading ? `Consultando ${label}…` : 'Esperando datos del agente local.')}</div>`;
    return;
  }

  if (filteredItems.length === 0) {
    container.innerHTML = `<div class="empty">${escapeHtml(`Sin ${label} para mostrar con los filtros actuales.`)}</div>`;
    return;
  }

  const cards = filteredItems
    .map((item) => {
      const stateCls = getInfraCardStateClass(item?.statusCode);
      const displayName = escapeHtml(item?.displayName || item?.sourceName || label);
      const oltPon = [cleanStr(item?.oltName) || 'Sin OLT asignada', cleanStr(item?.ponPort)]
        .filter(Boolean)
        .join(' · ');
      const rx1490 = cleanStr(item?.signalRx1490) || '—';
      const rx1310 = cleanStr(item?.signalRx1310) || '—';
      const lastChange =
        [cleanStr(item?.lastStatusChange), cleanStr(item?.lastStatusChangeAgo)]
          .filter(Boolean)
          .join(' · ') || '—';

      return `<div class="adminolt-hub-card smartolt-infra-card${stateCls}" data-infra-key="${escapeHtml(item?.key || '')}">
        <div class="adminolt-hub-top">
          <div class="adminolt-hub-name">${displayName}</div>
          ${renderStatusPill(item?.statusCode, item?.statusLabel, 'No encontrado')}
        </div>
        <div class="adminolt-hub-meta">
          <span class="adminolt-hub-olt">OLT/PON: <b>${escapeHtml(oltPon)}</b></span>
          <span class="smartolt-signal-line">Rx 1490: <b>${escapeHtml(rx1490)}</b> · Rx 1310: <b>${escapeHtml(rx1310)}</b></span>
          <span class="adminolt-hub-source">Último cambio: ${escapeHtml(lastChange)}</span>
        </div>
      </div>`;
    })
    .join('');

  container.innerHTML = `<div class="smartolt-infra-grid">${cards}</div>`;
}

function renderVipSection(vipAffected, hiddenVipCount) {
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

function renderPonOutageSection(subtitleId, listId, items) {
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
 * Renders the SmartOLT agent status bar, KPI strip, filters, and all 9 monitoring sections.
 */
export function renderSmartOltView() {
  renderAgentStatusBar();
  renderBanner();

  const data = snapshot.hasData && snapshot.data ? snapshot.data : null;
  renderKpis(data);

  const olts = Array.isArray(data?.olts) ? data.olts : [];
  const hubs = Array.isArray(data?.hubs) ? data.hubs : [];
  const sectoriales = Array.isArray(data?.sectoriales) ? data.sectoriales : [];
  const sections = data?.sections && typeof data.sections === 'object' ? data.sections : {};

  if ($('smartoltSearch')) {
    searchQuery = $('smartoltSearch').value ?? searchQuery;
  }

  syncFilterChips(olts, hubs, sectoriales);

  const filteredOlts = olts.filter((o) =>
    matchesFilter(o, [o?.name, o?.statusLabel, o?.uptime, o?.pingDetail])
  );
  const filteredHubs = hubs.filter((h) =>
    matchesFilter(h, [h?.displayName, h?.sourceName, h?.oltName, h?.ponPort, h?.statusLabel])
  );
  const filteredSectoriales = sectoriales.filter((s) =>
    matchesFilter(s, [s?.displayName, s?.sourceName, s?.oltName, s?.ponPort, s?.statusLabel])
  );

  renderOltsSection(olts, filteredOlts);
  renderInfraSection({
    subtitleId: 'smartoltHubsSubtitle',
    listId: 'smartoltHubsList',
    label: 'HUBs',
    items: hubs,
    filteredItems: filteredHubs,
  });
  renderInfraSection({
    subtitleId: 'smartoltSectorialesSubtitle',
    listId: 'smartoltSectorialesList',
    label: 'Sectoriales',
    items: sectoriales,
    filteredItems: filteredSectoriales,
  });

  const vipAffected = Array.isArray(sections.vipAffected) ? sections.vipAffected : [];
  const hiddenVipCount = toInt(sections.hiddenVipCount, 0);
  renderVipSection(vipAffected, hiddenVipCount);

  const signalVariations = Array.isArray(sections.signalVariations)
    ? sections.signalVariations
    : [];
  renderSignalsSection(signalVariations);

  renderPonOutageSection(
    'smartoltPartialLosSubtitle',
    'smartoltPartialLosList',
    Array.isArray(sections.partialLos) ? sections.partialLos : []
  );
  renderPonOutageSection(
    'smartoltFullLosSubtitle',
    'smartoltFullLosList',
    Array.isArray(sections.fullLos) ? sections.fullLos : []
  );
  renderPonOutageSection(
    'smartoltPowerSubtitle',
    'smartoltPowerList',
    Array.isArray(sections.powerFail) ? sections.powerFail : []
  );
  renderPonOutageSection(
    'smartoltOfflineSubtitle',
    'smartoltOfflineList',
    Array.isArray(sections.offline) ? sections.offline : []
  );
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

  try {
    const res = await fetchStatusFn(store.apiBaseUrl);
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

    renderSmartOltView();

    if (manual) {
      showToast('SmartOLT actualizado', 'check-circle');
    }
    return true;
  } catch (err) {
    lastError =
      err instanceof Error && err.message ? err.message : 'Error al consultar SmartOLT';
    isLoading = false;
    renderSmartOltView();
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
  statusFilter = '';
  searchQuery = '';
  fetchStatusFn = fetchSmartOltStatus;
  activePollIntervalMs = SMARTOLT_POLL_INTERVAL_MS;
  boundElements = new WeakSet();
}

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

/**
 * Initializes SmartOLT DOM bindings and visibility/network catch-up listeners.
 */
export function initSmartOltView({
  fetchStatusImpl = fetchSmartOltStatus,
  pollIntervalMs = SMARTOLT_POLL_INTERVAL_MS,
} = {}) {
  fetchStatusFn = fetchStatusImpl;
  activePollIntervalMs =
    Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : SMARTOLT_POLL_INTERVAL_MS;

  bindOnce($('smartoltSearch'), 'input', (event) => {
    searchQuery = event.target.value || '';
    renderSmartOltView();
  });

  bindOnce($('smartoltChips'), 'click', (event) => {
    const btn = event.target.closest('.filter-btn');
    if (!btn) return;
    statusFilter = btn.dataset.smartoltStatus || '';
    renderSmartOltView();
  });

  bindOnce($('btnSmartoltRefresh'), 'click', () => {
    void refreshSmartOltView({ manual: true });
  });

  bindOnce($('smartoltBanner'), 'click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'smartolt-refresh') {
      void refreshSmartOltView({ manual: true });
    }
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
