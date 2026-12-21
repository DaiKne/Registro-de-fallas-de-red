import { computeAdminOltStats } from '../domain/adminOlt.js';
import { escapeHtml, formatFriendlyDate } from '../domain/formatters.js';
import { computeNocOrderStats, formatElapsedMinutes } from '../domain/nocOrders.js';
import {
  computeEventStats,
  filterRecordsByMonth,
  formatMonthLabel,
  getLocalMonthKey,
  getStatusClass,
} from '../domain/records.js';
import { getConsolidated } from '../state/store.js';
import { getAdminOltSnapshot } from './adminOltView.js';
import { $ } from './dom.js';
import { renderIcon } from './icons.js';
import { getNocSnapshot } from './nocView.js';
import { getSmartOltSnapshot } from './smartOltView.js';

const MAX_SAE_ROWS = 5;
const MAX_ADMINOLT_ROWS = 6;
const MAX_SMARTOLT_ROWS = 6;
const MAX_SMARTOLT_ONLINE_ROWS = 5;
const MAX_REPORT_ROWS = 5;

let onNavigateFn = null;
let onOpenNocOrderFn = null;
let onOpenTicketFn = null;
let onRefreshAllFn = null;
let onRetryNocFn = null;
let onRetryAdminOltFn = null;
let onRetrySmartOltFn = null;
let boundElements = new WeakSet();

function cleanStr(value) {
  return String(value ?? '').trim();
}

function toInt(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : fallback;
}

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

function renderStatusPill(pillClass, label) {
  return `<span class="status-pill ${escapeHtml(pillClass)}">
    <span class="status-dot"></span>
    <span>${escapeHtml(label)}</span>
  </span>`;
}

function renderMetricsRow(metrics) {
  return metrics
    .map((m) => {
      const toneClass = m.tone ? ` ${m.tone}` : '';
      return `<div class="overview-metric-box${toneClass}">
        <div class="overview-metric-value">${escapeHtml(String(m.value))}</div>
        <div class="overview-metric-label">${escapeHtml(m.label)}</div>
      </div>`;
    })
    .join('');
}

function renderRetryState(message, actionName) {
  return `<div class="empty overview-empty-state">
    <div>${escapeHtml(message)}</div>
    <div class="mt-md">
      <button type="button" class="btn btn-compact" data-action="${escapeHtml(actionName)}">
        ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
      </button>
    </div>
  </div>`;
}

function formatLatestSyncTime(timestamps) {
  let latestMs = 0;
  for (const ts of timestamps) {
    const clean = cleanStr(ts);
    if (!clean) continue;
    const ms = Date.parse(clean);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
    }
  }
  if (!latestMs) return '';
  return new Date(latestMs).toLocaleTimeString('es-VE');
}

function getFriendlyReportStatus(estado) {
  if (estado === 'INICIO') return 'Iniciado';
  if (estado === 'ACTUALIZACION') return 'Actualizado';
  if (estado === 'FINALIZACION') return 'Finalizado';
  return estado || '—';
}

function getSaeSlaPillClass(sla) {
  if (sla === 'ok') return 'finalizacion';
  if (sla === 'danger') return 'danger';
  return 'actualizacion';
}

function getAdminOltPillClass(statusCode) {
  if (statusCode === 'online') return 'finalizacion';
  if (statusCode === 'offline') return 'danger';
  return 'actualizacion';
}

function getSmartOltPillClass(statusCode) {
  const code = cleanStr(statusCode).toLowerCase();
  if (code === 'online') return 'finalizacion';
  if (code === 'power_fail') return 'inicio';
  if (code === 'los' || code === 'offline') return 'danger';
  return 'actualizacion';
}

function formatSmartDuration(item, nowMs = Date.now()) {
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

  return '';
}

function buildSmartOltSummary(smart) {
  const data = smart.hasData && smart.data ? smart.data : null;
  const olts = Array.isArray(data?.olts) ? data.olts : [];
  const hubs = Array.isArray(data?.hubs) ? data.hubs : [];
  const sectoriales = Array.isArray(data?.sectoriales) ? data.sectoriales : [];
  const sections = data?.sections && typeof data.sections === 'object' ? data.sections : {};

  const isOnline = (item) => cleanStr(item?.statusCode).toLowerCase() === 'online';

  const totalOlts = olts.length;
  const oltsOnline = olts.filter(isOnline).length;
  const totalHubs = hubs.length;
  const hubsOnline = hubs.filter(isOnline).length;
  const totalSectoriales = sectoriales.length;
  const sectorialesOnline = sectoriales.filter(isOnline).length;

  const totalEquipos = totalOlts + totalHubs + totalSectoriales;
  const equiposOnline = oltsOnline + hubsOnline + sectorialesOnline;

  const degradedItems = [];
  for (const olt of olts) {
    if (!isOnline(olt)) {
      degradedItems.push({
        category: 'OLT',
        name: cleanStr(olt?.name) || 'OLT',
        statusCode: cleanStr(olt?.statusCode) || 'unknown',
        statusLabel: cleanStr(olt?.statusLabel) || 'Desconocido',
        duration: '',
      });
    }
  }
  for (const hub of hubs) {
    if (!isOnline(hub)) {
      degradedItems.push({
        category: 'HUB',
        name: cleanStr(hub?.displayName || hub?.sourceName) || 'HUB',
        statusCode: cleanStr(hub?.statusCode) || 'unknown',
        statusLabel: cleanStr(hub?.statusLabel) || 'Desconocido',
        duration: formatSmartDuration(hub),
      });
    }
  }
  for (const sec of sectoriales) {
    if (!isOnline(sec)) {
      degradedItems.push({
        category: 'Sectorial',
        name: cleanStr(sec?.displayName || sec?.sourceName) || 'Sectorial',
        statusCode: cleanStr(sec?.statusCode) || 'unknown',
        statusLabel: cleanStr(sec?.statusLabel) || 'Desconocido',
        duration: formatSmartDuration(sec),
      });
    }
  }

  const partialLos = Array.isArray(sections.partialLos) ? sections.partialLos : [];
  const fullLos = Array.isArray(sections.fullLos) ? sections.fullLos : [];

  const totalAlerts = fullLos.length + partialLos.length;

  return {
    olts,
    totalOlts,
    oltsOnline,
    totalHubs,
    hubsOnline,
    totalSectoriales,
    sectorialesOnline,
    totalEquipos,
    equiposOnline,
    degradedItems,
    alerts: {
      partialLos,
      fullLos,
    },
    totalAlerts,
  };
}

function resolveSmartAgentLabel(smart) {
  if (smart.disabled) return 'Desactivado temporalmente';
  const healthStatus = cleanStr(smart.agentHealth?.status).toLowerCase();
  if (healthStatus === 'circuit_open') return 'Protección IPS activa';
  if (!smart.hasData || !smart.data) return 'Esperando agente local';
  if (smart.stale) return 'Desactualizado';
  if (healthStatus === 'ok') return 'En vivo';
  return 'Error en agente';
}

function renderTopStatusBar({ sae, saeStats, admin, adminStats, smart, smartSummary, reportStats }) {
  const badgeEl = $('overviewHealthBadge');
  if (badgeEl) {
    const hasAnyExternalData =
      Boolean(sae.fetchedAt) || Boolean(admin.fetchedAt) || Boolean(smart.hasData);
    const anyLoading =
      (!sae.disabled && sae.isLoading) ||
      (!admin.disabled && admin.isLoading) ||
      (!smart.disabled && smart.isLoading);

    let cls = 'is-live';
    let text = 'Operación estable';

    if (!hasAnyExternalData && reportStats.total === 0 && anyLoading) {
      cls = 'is-neutral';
      text = 'Sincronizando…';
    } else if (
      (!admin.disabled && (adminStats.oltsOffline > 0 || adminStats.hubsOffline > 0)) ||
      (!smart.disabled && (smartSummary.degradedItems.length > 0 || smartSummary.alerts.fullLos.length > 0)) ||
      (!sae.disabled && saeStats.danger > 0)
    ) {
      cls = 'is-danger';
      text = 'Requiere atención';
    } else if (
      reportStats.active > 0 ||
      (!smart.disabled && smartSummary.alerts.partialLos.length > 0) ||
      (!smart.disabled && smart.hasData && smart.stale)
    ) {
      cls = 'is-warn';
      text =
        reportStats.active > 0
          ? `${reportStats.active} reporte(s) activo(s)`
          : 'Con avisos';
    }

    badgeEl.className = `overview-health-badge ${cls}`;
    badgeEl.textContent = text;
  }

  const syncInfoEl = $('overviewSyncInfo');
  if (syncInfoEl) {
    const timeLabel = formatLatestSyncTime([
      sae.fetchedAt,
      admin.fetchedAt,
      smart.collectedAt || smart.receivedAt,
    ]);
    syncInfoEl.textContent = timeLabel
      ? `Última actualización ${timeLabel} · SAE, AdminOLT, SmartOLT y Reportes`
      : 'Resumen en vivo de SAE, AdminOLT, SmartOLT y Reportes';
  }
}

function renderOverviewKpis({ sae, saeStats, admin, adminStats, smart, smartSummary, reportStats, currentMonth }) {
  const container = $('overviewKpiGrid');
  if (!container) return;

  const hasSae = Boolean(sae.fetchedAt || sae.orders.length);
  const hasAdmin = Boolean(admin.fetchedAt || adminStats.totalOlts);

  const cards = [
    {
      go: 'noc',
      icon: 'radio',
      dark: !sae.disabled && saeStats.danger > 0,
      value: sae.disabled ? 'Pausado' : hasSae ? String(saeStats.total) : '—',
      label: 'Órdenes en SAE',
      meta: sae.disabled
        ? 'Desactivado temporalmente'
        : hasSae
          ? `${saeStats.danger} vencidas · ${saeStats.ok} con tiempo`
          : sae.isLoading
            ? 'Consultando SaePlus…'
            : 'Pendiente de sincronización',
      metaTone: sae.disabled ? '' : saeStats.danger > 0 ? 'is-danger' : hasSae ? 'is-ok' : '',
    },
    {
      go: 'adminolt',
      icon: 'server',
      dark: !admin.disabled && (adminStats.oltsOffline > 0 || adminStats.hubsOffline > 0),
      value: admin.disabled
        ? 'Pausado'
        : hasAdmin
          ? `${adminStats.oltsOnline}/${adminStats.totalOlts}`
          : '—',
      label: "OLT's en AdminOLT",
      meta: admin.disabled
        ? 'Desactivado temporalmente'
        : hasAdmin
          ? `${adminStats.oltsOffline} offline · HUBs ${adminStats.hubsOnline}/${adminStats.totalHubs}`
          : admin.isLoading
            ? 'Consultando AdminOLT…'
            : 'Pendiente de sincronización',
      metaTone: admin.disabled
        ? ''
        : adminStats.oltsOffline > 0 || adminStats.hubsOffline > 0
          ? 'is-danger'
          : hasAdmin
            ? 'is-ok'
            : '',
    },
    {
      go: 'smartolt',
      icon: 'activity',
      dark: !smart.disabled && (smartSummary.degradedItems.length > 0 || smartSummary.totalAlerts > 0),
      value: smart.disabled
        ? 'Pausado'
        : smart.hasData
          ? `${smartSummary.equiposOnline}/${smartSummary.totalEquipos}`
          : '—',
      label: 'Equipos en SmartOLT',
      meta: smart.disabled
        ? 'Desactivado temporalmente'
        : smart.hasData
          ? `${smartSummary.degradedItems.length} con novedad · ${smartSummary.totalAlerts} alerta(s)`
          : 'Esperando agente local',
      metaTone: smart.disabled
        ? ''
        : smartSummary.degradedItems.length > 0 || smartSummary.alerts.fullLos.length > 0
          ? 'is-danger'
          : smartSummary.alerts.partialLos.length > 0
            ? 'is-warn'
            : smart.hasData
              ? 'is-ok'
              : '',
    },
    {
      go: 'ticket',
      icon: 'ticket',
      dark: reportStats.active > 0,
      value: String(reportStats.active),
      label: 'Reportes activos',
      meta: `${reportStats.total} en ${formatMonthLabel(currentMonth)} · ${reportStats.finalizacion} fin.`,
      metaTone: 'is-ok',
    },
  ];

  container.innerHTML = cards
    .map(
      (card) => `<button type="button" class="kpi-card overview-kpi-card" data-overview-go="${escapeHtml(card.go)}">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
          <span class="kpi-arrow">${renderIcon('chevron-right', 'icon-sm')}</span>
        </div>
        <div class="kpi-value">${escapeHtml(card.value)}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
        <div class="overview-kpi-meta${card.metaTone ? ` ${card.metaTone}` : ''}">${escapeHtml(card.meta)}</div>
      </button>`
    )
    .join('');
}

function renderSaeCard(sae, saeStats) {
  const subtitleEl = $('overviewSaeSubtitle');
  if (subtitleEl) {
    if (sae.disabled) {
      subtitleEl.textContent = 'Desactivado temporalmente';
    } else if (sae.isLoading && !sae.orders.length) {
      subtitleEl.textContent = 'Consultando SaePlus…';
    } else if (sae.lastError && !sae.orders.length) {
      subtitleEl.textContent = 'Error de conexión con SaePlus';
    } else {
      subtitleEl.textContent = `${saeStats.total} órdenes · ${saeStats.danger} vencidas`;
    }
  }

  const metricsEl = $('overviewSaeMetrics');
  if (metricsEl) {
    metricsEl.innerHTML = renderMetricsRow([
      { label: 'Total', value: sae.disabled ? '—' : saeStats.total },
      { label: 'Con tiempo', value: sae.disabled ? '—' : saeStats.ok, tone: !sae.disabled ? 'is-ok' : '' },
      {
        label: 'Vencidas',
        value: sae.disabled ? '—' : saeStats.danger,
        tone: !sae.disabled && saeStats.danger > 0 ? 'is-danger' : '',
      },
    ]);
  }

  const listEl = $('overviewSaeList');
  if (!listEl) return;

  if (sae.disabled) {
    listEl.innerHTML = '<div class="empty">SaePlus está desactivado temporalmente.</div>';
    return;
  }

  if (sae.isLoading && !sae.orders.length) {
    listEl.innerHTML = '<div class="empty">Consultando órdenes técnicas en SaePlus…</div>';
    return;
  }

  if (sae.lastError && !sae.orders.length) {
    listEl.innerHTML = renderRetryState(
      `No se pudieron cargar las órdenes de SaePlus: ${sae.lastError}`,
      'overview-retry-noc'
    );
    return;
  }

  if (!sae.orders.length) {
    listEl.innerHTML = '<div class="empty">Sin órdenes pendientes en SAE.</div>';
    return;
  }

  const prioritized = sae.orders
    .slice()
    .sort((a, b) => {
      const aDanger = a?.sla === 'danger' ? 1 : 0;
      const bDanger = b?.sla === 'danger' ? 1 : 0;
      return bDanger - aDanger;
    })
    .slice(0, MAX_SAE_ROWS);

  const rowsHtml = prioritized
    .map((order) => {
      const key = cleanStr(order?.idOrden || order?.nroOrden);
      const tipo = [order?.tipoOrden, order?.detalleTipoOrden].filter(Boolean).join(' · ') || 'Orden técnica';
      const meta = [
        order?.nroContrato ? `Abonado ${order.nroContrato}` : '',
        order?.cliente || '',
        order?.grupoTrabajo || '',
      ]
        .filter(Boolean)
        .join(' · ');
      const tiempo = formatElapsedMinutes(order?.tiempoTranscurrido) || '—';
      const pillClass = getSaeSlaPillClass(order?.sla);

      return `<button type="button" class="overview-row" data-overview-noc-order="${escapeHtml(key)}">
        <div class="overview-row-main">
          <div class="overview-row-title">
            <span class="ticket-id">${escapeHtml(order?.nroOrden || '—')}</span>
            <span class="overview-row-subject">${escapeHtml(tipo)}</span>
          </div>
          <div class="overview-row-meta">${escapeHtml(meta || 'Sin detalles')}</div>
        </div>
        <div class="overview-row-right">
          ${renderStatusPill(pillClass, order?.slaLabel || 'Sin indicador')}
          <span class="overview-row-time">${escapeHtml(tiempo)}</span>
        </div>
      </button>`;
    })
    .join('');

  listEl.innerHTML = `<div class="overview-list">${rowsHtml}</div>`;
}

function renderAdminOltCard(admin, adminStats) {
  const subtitleEl = $('overviewAdminOltSubtitle');
  if (subtitleEl) {
    if (admin.disabled) {
      subtitleEl.textContent = 'Desactivado temporalmente';
    } else if (admin.isLoading && !admin.olts.length && !admin.hubOnus.length) {
      subtitleEl.textContent = 'Consultando AdminOLT…';
    } else if (admin.lastError && !admin.olts.length && !admin.hubOnus.length) {
      subtitleEl.textContent = 'Error de conexión con AdminOLT';
    } else {
      subtitleEl.textContent = `${adminStats.oltsOnline}/${adminStats.totalOlts} OLTs online · ${adminStats.hubsOnline}/${adminStats.totalHubs} HUBs`;
    }
  }

  const metricsEl = $('overviewAdminOltMetrics');
  if (metricsEl) {
    metricsEl.innerHTML = renderMetricsRow([
      { label: 'OLTs Online', value: admin.disabled ? '—' : adminStats.oltsOnline, tone: !admin.disabled ? 'is-ok' : '' },
      {
        label: 'OLTs Offline',
        value: admin.disabled ? '—' : adminStats.oltsOffline,
        tone: !admin.disabled && adminStats.oltsOffline > 0 ? 'is-danger' : '',
      },
      {
        label: 'HUBs Online',
        value: admin.disabled ? '—' : `${adminStats.hubsOnline}/${adminStats.totalHubs}`,
        tone: admin.disabled
          ? ''
          : adminStats.hubsOffline > 0
            ? 'is-danger'
            : adminStats.totalHubs > 0
              ? 'is-ok'
              : '',
      },
      { label: 'Total ONUs', value: admin.disabled ? '—' : adminStats.totalOnus },
    ]);
  }

  const listEl = $('overviewAdminOltList');
  if (!listEl) return;

  if (admin.disabled) {
    listEl.innerHTML = '<div class="empty">AdminOLT está desactivado temporalmente.</div>';
    return;
  }

  if (admin.isLoading && !admin.olts.length && !admin.hubOnus.length) {
    listEl.innerHTML = '<div class="empty">Consultando OLTs y HUBs en AdminOLT…</div>';
    return;
  }

  if (admin.lastError && !admin.olts.length && !admin.hubOnus.length) {
    listEl.innerHTML = renderRetryState(
      `No se pudo consultar AdminOLT: ${admin.lastError}`,
      'overview-retry-adminolt'
    );
    return;
  }

  if (!admin.olts.length && !admin.hubOnus.length) {
    listEl.innerHTML = '<div class="empty">Sin OLTs ni HUBs registrados en AdminOLT.</div>';
    return;
  }

  const offlineOlts = admin.olts.filter((olt) => olt?.statusCode === 'offline');
  const offlineHubs = admin.hubOnus.filter((hub) => hub?.statusCode === 'offline');
  const remainingOlts = admin.olts.filter((olt) => olt?.statusCode !== 'offline');

  const items = [
    ...offlineOlts.map((olt) => ({
      tag: 'OLT',
      name: cleanStr(olt?.name) || '—',
      meta: `${toInt(olt?.totalOnus, 0)} ONUs · ${cleanStr(olt?.uptimeShort || olt?.uptime) || '—'}`,
      statusCode: olt?.statusCode,
      statusLabel: olt?.statusLabel || 'Offline',
    })),
    ...offlineHubs.map((hub) => ({
      tag: 'HUB',
      name: cleanStr(hub?.displayName || hub?.sourceName) || 'HUB',
      meta: cleanStr(hub?.oltName) ? `OLT: ${hub.oltName}` : 'Sin OLT asignada',
      statusCode: hub?.statusCode,
      statusLabel: hub?.statusLabel || 'Offline',
    })),
    ...remainingOlts.map((olt) => ({
      tag: 'OLT',
      name: cleanStr(olt?.name) || '—',
      meta: `${toInt(olt?.totalOnus, 0)} ONUs · ${cleanStr(olt?.uptimeShort || olt?.uptime) || '—'}`,
      statusCode: olt?.statusCode,
      statusLabel: olt?.statusLabel || 'Desconocido',
    })),
  ].slice(0, MAX_ADMINOLT_ROWS);

  const rowsHtml = items
    .map(
      (item) => `<button type="button" class="overview-row" data-overview-go="adminolt">
        <div class="overview-row-main">
          <div class="overview-row-title">
            <span class="overview-tag">${escapeHtml(item.tag)}</span>
            <span class="overview-row-subject">${escapeHtml(item.name)}</span>
          </div>
          <div class="overview-row-meta">${escapeHtml(item.meta)}</div>
        </div>
        <div class="overview-row-right">
          ${renderStatusPill(getAdminOltPillClass(item.statusCode), item.statusLabel)}
        </div>
      </button>`
    )
    .join('');

  listEl.innerHTML = `<div class="overview-list">${rowsHtml}</div>`;
}

function renderSmartOltAlertChips(alerts) {
  const entries = [
    { label: 'LOS Total', count: alerts.fullLos.length, tone: 'is-danger' },
    { label: 'LOS Parcial', count: alerts.partialLos.length, tone: 'is-warn' },
  ].filter((entry) => entry.count > 0);

  if (!entries.length) return '';

  return `<div class="overview-alert-chips">
    ${entries
      .map(
        (entry) => `<button type="button" class="overview-alert-chip ${entry.tone}" data-overview-go="smartolt">
          <span>${escapeHtml(entry.label)}</span>
          <b>${entry.count}</b>
        </button>`
      )
      .join('')}
  </div>`;
}

function renderSmartOltCard(smart, summary) {
  const subtitleEl = $('overviewSmartOltSubtitle');
  if (subtitleEl) {
    const agentLabel = resolveSmartAgentLabel(smart);
    subtitleEl.textContent = smart.hasData
      ? `${agentLabel} · ${summary.equiposOnline}/${summary.totalEquipos} equipos online`
      : agentLabel;
  }

  const metricsEl = $('overviewSmartOltMetrics');
  if (metricsEl) {
    const alertTone =
      summary.alerts.fullLos.length > 0
        ? 'is-danger'
        : summary.alerts.partialLos.length > 0
          ? 'is-warn'
          : '';
    metricsEl.innerHTML = renderMetricsRow([
      {
        label: 'OLTs',
        value: smart.hasData ? `${summary.oltsOnline}/${summary.totalOlts}` : '—',
        tone: smart.hasData && summary.oltsOnline === summary.totalOlts ? 'is-ok' : '',
      },
      {
        label: 'HUBs',
        value: smart.hasData ? `${summary.hubsOnline}/${summary.totalHubs}` : '—',
        tone: smart.hasData && summary.hubsOnline === summary.totalHubs ? 'is-ok' : '',
      },
      {
        label: 'Sectoriales',
        value: smart.hasData ? `${summary.sectorialesOnline}/${summary.totalSectoriales}` : '—',
        tone: smart.hasData && summary.sectorialesOnline === summary.totalSectoriales ? 'is-ok' : '',
      },
      {
        label: 'Alertas',
        value: smart.hasData ? summary.totalAlerts : '—',
        tone: alertTone,
      },
    ]);
  }

  const listEl = $('overviewSmartOltList');
  if (!listEl) return;

  if (smart.disabled) {
    listEl.innerHTML = '<div class="empty">SmartOLT está desactivado temporalmente.</div>';
    return;
  }

  if (!smart.hasData) {
    if (smart.isLoading) {
      listEl.innerHTML = '<div class="empty">Consultando estado de SmartOLT…</div>';
      return;
    }
    if (smart.lastError) {
      listEl.innerHTML = renderRetryState(
        `No se pudo consultar SmartOLT: ${smart.lastError}`,
        'overview-retry-smartolt'
      );
      return;
    }
    listEl.innerHTML = '<div class="empty">Esperando datos del agente local de SmartOLT.</div>';
    return;
  }

  const chipsHtml = renderSmartOltAlertChips(summary.alerts);

  if (summary.degradedItems.length > 0) {
    const rowsHtml = summary.degradedItems
      .slice(0, MAX_SMARTOLT_ROWS)
      .map(
        (item) => `<button type="button" class="overview-row" data-overview-go="smartolt">
          <div class="overview-row-main">
            <div class="overview-row-title">
              <span class="overview-tag">${escapeHtml(item.category)}</span>
              <span class="overview-row-subject">${escapeHtml(item.name)}</span>
            </div>
            ${item.duration ? `<div class="overview-row-meta">Desconexión: ${escapeHtml(item.duration)}</div>` : ''}
          </div>
          <div class="overview-row-right">
            ${renderStatusPill(getSmartOltPillClass(item.statusCode), item.statusLabel)}
          </div>
        </button>`
      )
      .join('');

    listEl.innerHTML = `${chipsHtml}<div class="overview-list">${rowsHtml}</div>`;
    return;
  }

  const okBanner = `<div class="overview-ok-banner">
    ${renderIcon('check-circle', 'icon-sm')}
    <span>Todos los equipos monitoreados están en línea</span>
  </div>`;

  const onlineOltsHtml = summary.olts
    .slice(0, MAX_SMARTOLT_ONLINE_ROWS)
    .map(
      (olt) => `<button type="button" class="overview-row" data-overview-go="smartolt">
        <div class="overview-row-main">
          <div class="overview-row-title">
            <span class="overview-tag">OLT</span>
            <span class="overview-row-subject">${escapeHtml(olt?.name || '—')}</span>
          </div>
          <div class="overview-row-meta">${escapeHtml(`${toInt(olt?.totalOnus, 0)} ONUs`)}</div>
        </div>
        <div class="overview-row-right">
          ${renderStatusPill(getSmartOltPillClass(olt?.statusCode), olt?.statusLabel || 'Online')}
        </div>
      </button>`
    )
    .join('');

  listEl.innerHTML = `${chipsHtml}${okBanner}${onlineOltsHtml ? `<div class="overview-list">${onlineOltsHtml}</div>` : ''}`;
}

function renderReportsCard(openReports, reportStats, currentMonth) {
  const monthLabel = formatMonthLabel(currentMonth);
  const subtitleEl = $('overviewReportsSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${reportStats.active} activo(s) · ${reportStats.total} en ${monthLabel}`;
  }

  const metricsEl = $('overviewReportsMetrics');
  if (metricsEl) {
    metricsEl.innerHTML = renderMetricsRow([
      { label: 'Activos', value: reportStats.active, tone: reportStats.active > 0 ? 'is-warn' : '' },
      { label: 'Iniciados', value: reportStats.inicio },
      { label: 'Seguimiento', value: reportStats.seguimiento },
      { label: 'Finalizados', value: reportStats.finalizacion, tone: 'is-ok' },
    ]);
  }

  const listEl = $('overviewReportsList');
  if (!listEl) return;

  if (!openReports.length) {
    listEl.innerHTML = '<div class="empty">Sin reportes abiertos actualmente.</div>';
    return;
  }

  const visible = openReports.slice(0, MAX_REPORT_ROWS);

  const rowsHtml = visible
    .map((r) => {
      const statusClass = getStatusClass(r.estado);
      const statusLabel = getFriendlyReportStatus(r.estado);
      const metaParts = [r.olt || 'Sin equipo'];
      if (r.ticket) metaParts.push(`Ticket: ${r.ticket}`);
      if (r.tiempoAfectacion) metaParts.push(r.tiempoAfectacion);

      return `<button type="button" class="overview-row" data-overview-ticket="${escapeHtml(r.corr)}">
        <div class="overview-row-main">
          <div class="overview-row-title">
            <span class="ticket-id">${escapeHtml(r.id)}</span>
            <span class="overview-row-subject">${escapeHtml(r.tipoFalla || 'Incidencia')}</span>
          </div>
          <div class="overview-row-meta">${escapeHtml(metaParts.join(' · '))}</div>
        </div>
        <div class="overview-row-right">
          ${renderStatusPill(statusClass, statusLabel)}
          <span class="overview-row-time">${escapeHtml(formatFriendlyDate(r.timestamp))}</span>
        </div>
      </button>`;
    })
    .join('');

  listEl.innerHTML = `<div class="overview-list">${rowsHtml}</div>`;
}

/**
 * Renders the unified Vista general dashboard with SAE, AdminOLT, SmartOLT, and Reportes summaries.
 */
export function renderOverviewView() {
  const sae = getNocSnapshot();
  const saeStats = computeNocOrderStats(sae.orders);

  const admin = getAdminOltSnapshot();
  const adminStats = computeAdminOltStats({ olts: admin.olts, hubOnus: admin.hubOnus });

  const smart = getSmartOltSnapshot();
  const smartSummary = buildSmartOltSummary(smart);

  const currentMonth = getLocalMonthKey();
  const allReports = getConsolidated();
  const openReports = allReports
    .filter((r) => r.estado !== 'FINALIZACION')
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const openStats = computeEventStats(openReports);
  const monthlyReports = filterRecordsByMonth(allReports, currentMonth);
  const monthlyStats = computeEventStats(monthlyReports);
  const reportStats = {
    ...monthlyStats,
    active: openStats.active,
    inicio: openStats.inicio,
    actualizacion: openStats.actualizacion,
    seguimiento: openStats.seguimiento,
  };

  renderTopStatusBar({
    sae,
    saeStats,
    admin,
    adminStats,
    smart,
    smartSummary,
    reportStats,
  });

  renderOverviewKpis({
    sae,
    saeStats,
    admin,
    adminStats,
    smart,
    smartSummary,
    reportStats,
    currentMonth,
  });

  renderSaeCard(sae, saeStats);
  renderAdminOltCard(admin, adminStats);
  renderSmartOltCard(smart, smartSummary);
  renderReportsCard(openReports, reportStats, currentMonth);
}

/**
 * Resets overviewView callbacks and bound DOM references (used in tests).
 */
export function resetOverviewViewState() {
  onNavigateFn = null;
  onOpenNocOrderFn = null;
  onOpenTicketFn = null;
  onRefreshAllFn = null;
  onRetryNocFn = null;
  onRetryAdminOltFn = null;
  onRetrySmartOltFn = null;
  boundElements = new WeakSet();
}

/**
 * Initializes Vista general delegated interactions and performs an initial render.
 */
export function initOverviewView({
  onNavigate = null,
  onOpenNocOrder = null,
  onOpenTicket = null,
  onRefreshAll = null,
  onRetryNoc = null,
  onRetryAdminOlt = null,
  onRetrySmartOlt = null,
} = {}) {
  onNavigateFn = typeof onNavigate === 'function' ? onNavigate : null;
  onOpenNocOrderFn = typeof onOpenNocOrder === 'function' ? onOpenNocOrder : null;
  onOpenTicketFn = typeof onOpenTicket === 'function' ? onOpenTicket : null;
  onRefreshAllFn = typeof onRefreshAll === 'function' ? onRefreshAll : null;
  onRetryNocFn = typeof onRetryNoc === 'function' ? onRetryNoc : null;
  onRetryAdminOltFn = typeof onRetryAdminOlt === 'function' ? onRetryAdminOlt : null;
  onRetrySmartOltFn = typeof onRetrySmartOlt === 'function' ? onRetrySmartOlt : null;

  bindOnce($('btnOverviewRefresh'), 'click', () => {
    onRefreshAllFn?.();
  });

  bindOnce($('pLive'), 'click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'overview-retry-noc') {
        onRetryNocFn?.();
        return;
      }
      if (action === 'overview-retry-adminolt') {
        onRetryAdminOltFn?.();
        return;
      }
      if (action === 'overview-retry-smartolt') {
        onRetrySmartOltFn?.();
        return;
      }
    }

    const nocOrderEl = event.target.closest('[data-overview-noc-order]');
    if (nocOrderEl) {
      onOpenNocOrderFn?.(nocOrderEl.dataset.overviewNocOrder);
      return;
    }

    const ticketEl = event.target.closest('[data-overview-ticket]');
    if (ticketEl) {
      onOpenTicketFn?.(ticketEl.dataset.overviewTicket);
      return;
    }

    const goEl = event.target.closest('[data-overview-go]');
    if (goEl) {
      onNavigateFn?.(goEl.dataset.overviewGo);
    }
  });

  renderOverviewView();
}
