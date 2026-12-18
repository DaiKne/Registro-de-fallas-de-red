import { AUTH_ROLES } from '../config.js';
import {
  XLSX_MIME_TYPE,
  buildOrdenesSaeCsv,
  buildOrdenesSaeExportFilename,
  buildOrdenesSaeJson,
  buildOrdenesSaeXlsx,
} from '../domain/export.js';
import { escapeHtml } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import { formatMonthLabel } from '../domain/records.js';
import { fetchOrdenesSae } from '../services/api.js';
import { store } from '../state/store.js';
import { $, copyText, showToast, syncMonthSelectOptions, triggerDownload } from './dom.js';
import { renderIcon } from './icons.js';

const OS_PAGE_STEP = 25;
const SLA_LIMIT_MINUTES = 15;
const SLA_LIMIT_SECONDS = SLA_LIMIT_MINUTES * 60;

function formatElapsedMinSec(diffSeconds) {
  const safeSec = Number.isFinite(diffSeconds) ? Math.max(0, Math.floor(diffSeconds)) : 0;
  const totalMin = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${totalMin} min ${secs} seg`;
}

function getOrderElapsedSeconds(order) {
  if (
    order?.tiempoTranscurridoSeg !== null &&
    order?.tiempoTranscurridoSeg !== undefined &&
    order?.tiempoTranscurridoSeg !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoSeg))
  ) {
    return Math.max(0, Math.floor(Number(order.tiempoTranscurridoSeg)));
  }
  if (
    order?.tiempoTranscurridoMin !== null &&
    order?.tiempoTranscurridoMin !== undefined &&
    order?.tiempoTranscurridoMin !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoMin))
  ) {
    return Math.max(0, Math.floor(Number(order.tiempoTranscurridoMin) * 60));
  }
  return null;
}

function getOrderElapsedText(order) {
  if (
    order?.tiempoTranscurridoSeg !== null &&
    order?.tiempoTranscurridoSeg !== undefined &&
    order?.tiempoTranscurridoSeg !== '' &&
    Number.isFinite(Number(order.tiempoTranscurridoSeg))
  ) {
    return formatElapsedMinSec(Number(order.tiempoTranscurridoSeg));
  }
  return order?.tiempoTranscurridoTexto || '—';
}

let allOrders = [];
let serverStats = {
  total: 0,
  activeTracking: 0,
  avgMinutes: null,
  withinSla: 0,
  outsideSla: 0,
};
let lastError = '';
let syncWarning = '';
let isLoading = false;
let hasLoaded = false;

let monthFilter = '';
let analistaFilter = '';
let searchQuery = '';
let visibleLimit = OS_PAGE_STEP;
let selectedId = 0;

let fetchOrdenesSaeFn = fetchOrdenesSae;
let getRoleFn = () => '';

function isAdminActive() {
  const role = String(getRoleFn?.() || '').trim().toLowerCase();
  return role === AUTH_ROLES.ADMIN || role === AUTH_ROLES.SUPERADMIN;
}

function getOrderMonthKey(order) {
  const ref = String(
    order?.fechaFinalizacion || order?.fechaInicio || order?.fechaRegistro || ''
  ).trim();
  const key = ref.slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? key : '';
}

function syncAnalistaSelectOptions() {
  const selectEl = $('osAnalista');
  if (!selectEl) return '';

  const seen = new Map();
  for (const order of allOrders) {
    const label = String(order?.analistaNombre || order?.loginFinalizacion || '').trim();
    if (!label) continue;
    const key = order?.analistaId ? `id:${order.analistaId}` : `name:${label}`;
    if (!seen.has(key)) {
      seen.set(key, { value: key, label });
    }
  }

  const options = Array.from(seen.values()).sort((a, b) => a.label.localeCompare(b.label, 'es'));
  const validValues = new Set(options.map((o) => o.value));
  const nextVal = validValues.has(analistaFilter) ? analistaFilter : '';

  selectEl.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'Todos los analistas';
  selectEl.appendChild(allOpt);

  for (const optItem of options) {
    const opt = document.createElement('option');
    opt.value = optItem.value;
    opt.textContent = optItem.label;
    selectEl.appendChild(opt);
  }

  selectEl.value = nextVal;
  return nextVal;
}

function syncMonthFilterOptions() {
  const selectEl = $('osMonth');
  if (!selectEl) return '';
  const monthSet = new Set();
  for (const order of allOrders) {
    const key = getOrderMonthKey(order);
    if (key) monthSet.add(key);
  }
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  return syncMonthSelectOptions(selectEl, months, {
    selectedValue: monthFilter,
    allLabel: 'Todos los meses',
    allPosition: 'first',
  });
}

export function filterOrdenesSaeList(
  orders = [],
  { month = '', analista = '', query = '' } = {}
) {
  const list = Array.isArray(orders) ? orders : [];
  const cleanMonth = String(month ?? '').trim();
  const cleanAnalista = String(analista ?? '').trim();
  const words = normalizeSearchText(query).split(' ').filter(Boolean);

  return list.filter((order) => {
    if (cleanMonth && getOrderMonthKey(order) !== cleanMonth) {
      return false;
    }
    if (cleanAnalista) {
      const label = String(order?.analistaNombre || order?.loginFinalizacion || '').trim();
      const orderKey = order?.analistaId ? `id:${order.analistaId}` : `name:${label}`;
      if (orderKey !== cleanAnalista) {
        return false;
      }
    }
    if (words.length > 0) {
      const haystack = normalizeSearchText(
        [
          order?.nroOrden,
          order?.nroContrato,
          order?.cliente,
          order?.tipoOrden,
          order?.detalleTipoOrden,
          order?.grupoTrabajo,
          order?.franquicia,
          order?.ciudad,
          order?.sector,
          order?.observacion,
          order?.comentarioFinalizacion,
          order?.analistaNombre,
          order?.loginFinalizacion,
        ].join(' ')
      );
      if (!words.every((w) => haystack.includes(w))) {
        return false;
      }
    }
    return true;
  });
}

function computeFilteredStats(filtered) {
  let secsSum = 0;
  let secsCount = 0;
  let withinSla = 0;
  let outsideSla = 0;

  for (const order of filtered) {
    const secs = getOrderElapsedSeconds(order);
    if (secs !== null) {
      secsSum += secs;
      secsCount += 1;
      if (secs <= SLA_LIMIT_SECONDS) withinSla += 1;
      else outsideSla += 1;
    }
  }

  const avgSeconds = secsCount > 0 ? Math.round(secsSum / secsCount) : null;
  const avgMinutes = secsCount > 0 ? Math.round((secsSum / secsCount / 60) * 10) / 10 : null;
  const avgTexto = avgSeconds !== null ? formatElapsedMinSec(avgSeconds) : null;

  return {
    total: filtered.length,
    avgMinutes,
    avgSeconds,
    avgTexto,
    withinSla,
    outsideSla,
    activeTracking: Number(serverStats?.activeTracking ?? 0),
  };
}

function renderOsKpiCards(stats) {
  const container = $('osKpiGrid');
  if (!container) return;

  const avgText = stats.avgTexto || (stats.avgMinutes !== null ? `${stats.avgMinutes} min` : '—');
  const cards = [
    { icon: 'folder-check', dark: false, value: String(stats.total), label: 'Finalizadas' },
    { icon: 'clock', dark: false, value: avgText, label: 'Tiempo promedio' },
    { icon: 'check-circle', dark: false, value: String(stats.withinSla), label: 'En SLA (≤ 15 min)' },
    {
      icon: 'alert-triangle',
      dark: stats.outsideSla > 0,
      value: String(stats.outsideSla),
      label: 'Fuera SLA (> 15 min)',
    },
  ];

  container.innerHTML = cards
    .map(
      (card) => `<div class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
        </div>
        <div class="kpi-value">${escapeHtml(card.value)}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </div>`
    )
    .join('');
}

function updateOsSyncInfo() {
  const infoEl = $('osSyncInfo');
  if (!infoEl) return;

  if (isLoading && !hasLoaded) {
    infoEl.textContent = 'Consultando historial SAE…';
    return;
  }
  if (lastError && !hasLoaded) {
    infoEl.textContent = 'Error al cargar historial SAE';
    return;
  }

  const trackingCount = Number(serverStats?.activeTracking ?? 0);
  const expiredCount = Number(serverStats?.expiredTracking ?? 0);
  const trackingLabel =
    trackingCount === 1
      ? '1 orden en seguimiento (24 h)'
      : `${trackingCount} órdenes en seguimiento (24 h)`;
  const expiredSuffix = expiredCount > 0 ? ` · ${expiredCount} expiradas` : '';
  infoEl.textContent = `${allOrders.length} orden(es) finalizada(s) · ${trackingLabel}${expiredSuffix}`;
}

function updateOsBanner() {
  const banner = $('osBanner');
  if (!banner) return;
  if (lastError && allOrders.length > 0) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>No se pudo actualizar Historial SAE:</b> ${escapeHtml(lastError)}.</span></span><button type="button" class="btn-action btn-update" data-action="os-retry">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;
    return;
  }
  if (syncWarning) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>Diagnóstico sincronización SAE:</b> ${escapeHtml(syncWarning)}</span></span><button type="button" class="btn-action btn-update" data-action="os-retry">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;
    return;
  }
  banner.className = 'banner';
  banner.innerHTML = '';
}

function getSlaBadgeClass(order) {
  const secs = getOrderElapsedSeconds(order);
  if (secs === null) {
    return 'actualizacion';
  }
  return secs <= SLA_LIMIT_SECONDS ? 'finalizacion' : 'danger';
}

function renderOsRow(order) {
  const slaClass = getSlaBadgeClass(order);
  const isSelected = selectedId > 0 && selectedId === Number(order.id);
  const locationText = [order.franquicia, order.ciudad, order.sector].filter(Boolean).join(' · ');
  const tipoLabel = [order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || '—';
  const analistaLabel = order.analistaNombre || order.loginFinalizacion || 'Sin asignar';
  const loginSub =
    order.loginFinalizacion && order.analistaNombre !== order.loginFinalizacion
      ? order.loginFinalizacion
      : '';
  const inicioLabel = [order.fechaInicio, order.horaInicio].filter(Boolean).join(' · ') || '—';
  const finLabel =
    [order.fechaFinalizacion, order.horaFinalizacion].filter(Boolean).join(' · ') || '—';

  const metaParts = [];
  if (order.nroContrato) metaParts.push(`<span>Abonado: <b>${escapeHtml(order.nroContrato)}</b></span>`);
  if (order.cliente) metaParts.push(`<span>${escapeHtml(order.cliente)}</span>`);
  if (order.grupoTrabajo) metaParts.push(`<span>Grupo: ${escapeHtml(order.grupoTrabajo)}</span>`);
  if (locationText) metaParts.push(`<span>Ubicación: ${escapeHtml(locationText)}</span>`);

  const obsPreview = order.observacion
    ? `<div class="noc-obs-preview" title="${escapeHtml(order.observacion)}">${escapeHtml(order.observacion)}</div>`
    : '';

  return `<div class="os-row ${isSelected ? 'selected' : ''}" data-os-id="${Number(order.id)}">
    <div class="report-main-cell">
      <div class="report-icon-box ${slaClass}">${renderIcon('folder-check', 'icon-sm')}</div>
      <div class="report-main-text">
        <div class="report-title-line">
          <span class="ticket-id">${escapeHtml(order.nroOrden || order.idOrden || '—')}</span>
          <span class="report-title">${escapeHtml(tipoLabel)}</span>
        </div>
        <div class="report-sub">${metaParts.join('')}</div>
        ${obsPreview}
      </div>
    </div>
    <div class="report-node">
      <div>${escapeHtml(analistaLabel)}</div>
      ${loginSub ? `<div class="noc-status-sub">${escapeHtml(loginSub)}</div>` : ''}
    </div>
    <div class="report-date">
      <div>Inicio: ${escapeHtml(inicioLabel)}</div>
      <div class="noc-status-sub">Fin: ${escapeHtml(finLabel)}</div>
    </div>
    <div>
      <span class="status-pill ${slaClass}">
        <span class="status-dot"></span>
        <span>${escapeHtml(getOrderElapsedText(order))}</span>
      </span>
    </div>
    <div class="row-actions">
      <button type="button" class="btn-action btn-ticket" data-action="os-detail" data-os-id="${Number(order.id)}">
        ${renderIcon('search', 'icon-xs')}Ver detalle
      </button>
    </div>
  </div>`;
}

export function formatOrdenSaeSummary(order = {}) {
  const location = [order.franquicia, order.ciudad, order.sector].filter(Boolean).join(' · ');
  const lines = [
    `Orden SAE: ${order.nroOrden || order.idOrden || '—'} | Abonado: ${order.nroContrato || '—'}`,
    `Cliente: ${order.cliente || '—'}`,
    `Tipo: ${[order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || '—'}`,
    `Grupo: ${order.grupoTrabajo || '—'} | Ubicación: ${location || '—'}`,
    `Analista finalización: ${order.analistaNombre || '—'}${order.loginFinalizacion ? ` (${order.loginFinalizacion})` : ''}`,
    `Inicio: ${[order.fechaInicio, order.horaInicio].filter(Boolean).join(' ') || '—'}`,
    `Finalización: ${[order.fechaFinalizacion, order.horaFinalizacion].filter(Boolean).join(' ') || '—'}`,
    `Tiempo transcurrido: ${getOrderElapsedText(order)}`,
  ];
  if (order.observacion) lines.push(`Observación inicial: ${order.observacion}`);
  if (order.comentarioFinalizacion) {
    lines.push(`Comentario finalización: ${order.comentarioFinalizacion}`);
  }
  return lines.join('\n');
}

export function renderOrdenesSaeView() {
  monthFilter = syncMonthFilterOptions();
  analistaFilter = syncAnalistaSelectOptions();

  const query = $('osSearch') ? $('osSearch').value : searchQuery;
  searchQuery = query;

  const filtered = filterOrdenesSaeList(allOrders, {
    month: monthFilter,
    analista: analistaFilter,
    query,
  });

  const stats = computeFilteredStats(filtered);
  renderOsKpiCards(stats);
  updateOsSyncInfo();
  updateOsBanner();

  const subtitleEl = $('osSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${filtered.length} de ${allOrders.length} órdenes finalizadas`;
  }

  const listEl = $('osList');
  if (!listEl) return;

  if (!isAdminActive()) {
    listEl.innerHTML = '<div class="empty">Acceso restringido a administradores.</div>';
    return;
  }

  if (allOrders.length === 0 && isLoading) {
    listEl.innerHTML = '<div class="empty">Cargando órdenes finalizadas desde la base de datos…</div>';
    return;
  }

  if (allOrders.length === 0 && lastError) {
    listEl.innerHTML = `<div class="empty noc-error-state">
      <div>No se pudieron cargar las órdenes SAE: <b>${escapeHtml(lastError)}</b></div>
      <div class="mt-md">
        <button type="button" class="btn btn-compact" data-action="os-retry">
          ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
        </button>
      </div>
    </div>`;
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty">Aún no hay órdenes SAE finalizadas con los filtros actuales.</div>';
    return;
  }

  const head = `<div class="os-head">
    <span>Orden / Cliente</span>
    <span>Analista</span>
    <span>Inicio / Fin</span>
    <span>Duración</span>
    <span>Acción</span>
  </div>`;

  const visible = filtered.slice(0, visibleLimit);
  const rowsHtml = visible.map(renderOsRow).join('');
  const moreHtml =
    filtered.length > visibleLimit
      ? `<div class="panel-more-wrap"><button type="button" class="btn ghost w-full" data-action="os-more">Ver más (${filtered.length - visibleLimit})</button></div>`
      : '';
  const footerHtml = `<div class="panel-footer"><span>Mostrando <b>${visible.length}</b> de <b>${filtered.length}</b> órdenes</span></div>`;

  listEl.innerHTML = head + rowsHtml + moreHtml + footerHtml;
}

export function closeOrdenSaeDetail() {
  $('osDetailModal')?.classList.remove('show');
}

export function openOrdenSaeDetail(id) {
  const numId = Number(id);
  const order = allOrders.find((item) => Number(item.id) === numId);
  if (!order) return false;

  selectedId = numId;
  renderOrdenesSaeView();

  const titleEl = $('osModalTitle');
  const subtitleEl = $('osModalSubtitle');
  const metaEl = $('osModalMeta');
  const obsEl = $('osModalObs');
  const commentEl = $('osModalComment');
  const commentWrap = $('osModalCommentWrap');

  if (titleEl) {
    titleEl.textContent = `Orden SAE · ${order.nroOrden || order.idOrden || `#${order.id}`}`;
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${[order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || 'Orden técnica'} · ${getOrderElapsedText(order)}`;
  }

  if (metaEl) {
    const items = [
      ['N° Orden', order.nroOrden || '—'],
      ['N° Abonado', order.nroContrato || '—'],
      ['Cliente', order.cliente || '—'],
      ['Grupo de trabajo', order.grupoTrabajo || 'Sin asignar'],
      ['Ubicación', [order.franquicia, order.ciudad, order.sector].filter(Boolean).join(' · ') || '—'],
      [
        'Analista finalización',
        order.analistaNombre
          ? `${order.analistaNombre}${order.loginFinalizacion ? ` (${order.loginFinalizacion})` : ''}`
          : order.loginFinalizacion || 'Sin asignar',
      ],
      ['Usuario emisión SAE', order.loginEmision || '—'],
      ['Inicio en SaePlus', [order.fechaInicio, order.horaInicio].filter(Boolean).join(' · ') || '—'],
      [
        'Finalización en SaePlus',
        [order.fechaFinalizacion, order.horaFinalizacion].filter(Boolean).join(' · ') || '—',
      ],
      ['Tiempo transcurrido', getOrderElapsedText(order)],
      ['Registrado en BD', order.fechaRegistro || '—'],
    ];

    metaEl.innerHTML = items
      .map(
        ([label, value]) => `<div class="noc-meta-item">
          <div class="noc-meta-label">${escapeHtml(label)}</div>
          <div class="noc-meta-value">${escapeHtml(value)}</div>
        </div>`
      )
      .join('');
  }

  if (obsEl) {
    obsEl.textContent = order.observacion || 'Sin observación registrada.';
  }
  if (commentEl && commentWrap) {
    const hasComment = Boolean(order.comentarioFinalizacion);
    commentWrap.classList.toggle('is-hidden', !hasComment);
    commentEl.textContent = order.comentarioFinalizacion || '';
  }

  $('osDetailModal')?.classList.add('show');
  return true;
}

export async function loadOrdenesSae({ manual = false } = {}) {
  if (!isAdminActive()) {
    allOrders = [];
    hasLoaded = false;
    lastError = '';
    renderOrdenesSaeView();
    return false;
  }
  if (isLoading) return false;

  isLoading = true;
  const refreshBtn = $('btnOsRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  updateOsSyncInfo();
  if (!allOrders.length) {
    renderOrdenesSaeView();
  }

  try {
    const res = await fetchOrdenesSaeFn(store.apiBaseUrl, {
      limit: 500,
      role: AUTH_ROLES.ADMIN,
      sync: Boolean(manual),
    });
    allOrders = Array.isArray(res?.data) ? res.data : [];
    serverStats = res?.stats || serverStats;
    syncWarning = res?.sync && res.sync.ok === false ? String(res.sync.error || 'Error al sincronizar con SaePlus') : '';
    hasLoaded = true;
    lastError = '';
    isLoading = false;
    renderOrdenesSaeView();
    if (manual) {
      if (syncWarning) {
        showToast(`Sincronización SAE con advertencia: ${syncWarning}`, 'alert-triangle');
      } else {
        const savedNow = Number(res?.sync?.finalizedSaved ?? 0);
        const suffix = savedNow > 0 ? ` · ${savedNow} nueva(s) registrada(s)` : '';
        showToast(`Historial SAE actualizado · ${allOrders.length} orden(es)${suffix}`, 'check-circle');
      }
    }
    return true;
  } catch (err) {
    lastError = err instanceof Error && err.message ? err.message : 'Error al consultar historial SAE';
    isLoading = false;
    renderOrdenesSaeView();
    if (manual) {
      showToast(lastError, 'alert-triangle');
    }
    return false;
  } finally {
    isLoading = false;
    if (refreshBtn) refreshBtn.disabled = false;
    updateOsSyncInfo();
  }
}

function getCurrentFilteredAndLabels() {
  const filtered = filterOrdenesSaeList(allOrders, {
    month: monthFilter,
    analista: analistaFilter,
    query: searchQuery,
  });
  const anaSelect = $('osAnalista');
  const selectedOpt = anaSelect?.options?.find?.((o) => o.value === analistaFilter);
  const analistaLabel = analistaFilter ? selectedOpt?.textContent || '' : '';
  return { filtered, analistaLabel };
}

function exportFilteredOrdenesSae(format) {
  if (!isAdminActive()) return;
  const { filtered, analistaLabel } = getCurrentFilteredAndLabels();
  if (!filtered.length) {
    showToast('No hay órdenes SAE finalizadas para exportar', 'alert-triangle');
    return;
  }

  if (format === 'xlsx') {
    const bytes = buildOrdenesSaeXlsx(filtered, {
      month: monthFilter,
      analistaLabel,
    });
    triggerDownload(bytes, buildOrdenesSaeExportFilename('xlsx', { month: monthFilter }), XLSX_MIME_TYPE);
    showToast(`Exportadas ${filtered.length} orden(es) SAE en Excel (.xlsx)`, 'download');
    return;
  }

  if (format === 'csv') {
    const csv = buildOrdenesSaeCsv(filtered);
    triggerDownload(
      csv,
      buildOrdenesSaeExportFilename('csv', { month: monthFilter }),
      'text/csv;charset=utf-8;'
    );
    showToast(`Exportadas ${filtered.length} orden(es) SAE en CSV`, 'download');
    return;
  }

  const json = buildOrdenesSaeJson(filtered, {
    month: monthFilter || null,
    analista: analistaLabel || null,
    query: searchQuery || null,
  });
  triggerDownload(
    json,
    buildOrdenesSaeExportFilename('json', { month: monthFilter }),
    'application/json;charset=utf-8;'
  );
  showToast(`Exportadas ${filtered.length} orden(es) SAE en JSON`, 'download');
}

export function resetOrdenesSaeViewState() {
  allOrders = [];
  serverStats = { total: 0, activeTracking: 0, avgMinutes: null, withinSla: 0, outsideSla: 0 };
  lastError = '';
  syncWarning = '';
  isLoading = false;
  hasLoaded = false;
  monthFilter = '';
  analistaFilter = '';
  searchQuery = '';
  visibleLimit = OS_PAGE_STEP;
  selectedId = 0;
  fetchOrdenesSaeFn = fetchOrdenesSae;
  getRoleFn = () => '';
  closeOrdenSaeDetail();
}

export function initOrdenesSaeView({
  fetchOrdenesSaeImpl = fetchOrdenesSae,
  getRole = () => '',
} = {}) {
  fetchOrdenesSaeFn = typeof fetchOrdenesSaeImpl === 'function' ? fetchOrdenesSaeImpl : fetchOrdenesSae;
  getRoleFn = typeof getRole === 'function' ? getRole : () => '';

  $('osMonth')?.addEventListener('change', (event) => {
    monthFilter = event.target.value || '';
    visibleLimit = OS_PAGE_STEP;
    renderOrdenesSaeView();
  });

  $('osAnalista')?.addEventListener('change', (event) => {
    analistaFilter = event.target.value || '';
    visibleLimit = OS_PAGE_STEP;
    renderOrdenesSaeView();
  });

  $('osSearch')?.addEventListener('input', (event) => {
    searchQuery = event.target.value || '';
    visibleLimit = OS_PAGE_STEP;
    renderOrdenesSaeView();
  });

  $('btnOsRefresh')?.addEventListener('click', () => {
    void loadOrdenesSae({ manual: true });
  });

  $('osBanner')?.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'os-retry') {
      void loadOrdenesSae({ manual: true });
    }
  });

  $('osList')?.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'os-retry') {
      void loadOrdenesSae({ manual: true });
      return;
    }
    if (actionEl?.dataset.action === 'os-more') {
      visibleLimit += OS_PAGE_STEP;
      renderOrdenesSaeView();
      return;
    }
    const rowEl = event.target.closest('[data-os-id]');
    if (rowEl) {
      openOrdenSaeDetail(rowEl.dataset.osId);
    }
  });

  $('btnOsExportExcel')?.addEventListener('click', () => exportFilteredOrdenesSae('xlsx'));
  $('btnOsExportCsv')?.addEventListener('click', () => exportFilteredOrdenesSae('csv'));
  $('btnOsExportJson')?.addEventListener('click', () => exportFilteredOrdenesSae('json'));

  $('btnCloseOsModal')?.addEventListener('click', closeOrdenSaeDetail);
  $('btnCloseOsModalFooter')?.addEventListener('click', closeOrdenSaeDetail);
  $('btnCopyOsOrder')?.addEventListener('click', () => {
    const order = allOrders.find((item) => Number(item.id) === Number(selectedId));
    if (order) {
      copyText(formatOrdenSaeSummary(order));
    }
  });
}

export { formatMonthLabel };
