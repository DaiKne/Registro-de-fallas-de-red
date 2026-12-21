import { NOC_POLL_INTERVAL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import {
  computeNocOrderStats,
  extractNocFilterOptions,
  filterNocOrders,
  filterNocScopedOrders,
  formatElapsedMinutes,
  formatNocOrderSummary,
  normalizeNocOrderForView,
  sortNocOrdersNewestFirst,
} from '../domain/nocOrders.js';
import { fetchNocOrdenes } from '../services/api.js';
import { createBackgroundInterval } from '../services/backgroundKeepAlive.js';
import { store } from '../state/store.js';
import { $, copyText, showToast } from './dom.js';
import { renderIcon } from './icons.js';
import {
  clearAllUnreadNotifications,
  getNocUnreadOrdersList,
  renderNotificationCenter,
  resetNotificationCenterState,
  setNocUnreadOrders,
} from './notificationCenter.js';
import { notifyNocOrdersPush } from './pushNotifications.js';
import { playNotificationSound } from './sound.js';

const NOC_PAGE_STEP = 25;

let orders = [];
let totalCount = 0;
let truncated = false;
let fetchedAt = '';
let lastSyncMs = 0;
let lastError = '';
let isLoading = false;
let isDisabled = false;
let disabledAt = null;
let disabledBy = null;
let pollHandle = null;
let docListenersBound = false;

let hasBaseline = false;
let seenOrderIds = new Set();

let slaFilter = '';
let franqFilter = '';
let tipoFilter = '';
let searchQuery = '';
let visibleLimit = NOC_PAGE_STEP;
let selectedOrderId = '';

let fetchOrdersFn = fetchNocOrdenes;
let activePollIntervalMs = NOC_POLL_INTERVAL_MS;
let onNavigateToNocFn = null;
let onDataUpdatedFn = null;
let playSoundFn = playNotificationSound;
let notifyOrdersPushFn = notifyNocOrdersPush;

export function getNocSnapshot() {
  return {
    orders,
    totalCount,
    truncated,
    fetchedAt,
    lastError,
    isLoading,
    disabled: isDisabled,
    disabledAt,
    disabledBy,
  };
}

/**
 * Updates the local paused state for SaePlus (e.g. right after a superadmin toggle).
 */
export function setNocIntegrationDisabled({ disabled, disabledAt: at = null, disabledBy: by = null } = {}) {
  isDisabled = Boolean(disabled);
  disabledAt = isDisabled ? at ?? null : null;
  disabledBy = isDisabled ? by ?? null : null;
  if (isDisabled) {
    orders = [];
    totalCount = 0;
    truncated = false;
    fetchedAt = '';
    lastError = '';
    hasBaseline = false;
    seenOrderIds = new Set();
    lastSyncMs = Date.now();
  }
  renderNocOrders();
  onDataUpdatedFn?.();
}

function getOrderKey(order) {
  return String(order?.idOrden || order?.nroOrden || '').trim();
}

function getSlaIcon(sla) {
  if (sla === 'ok') return 'check-circle';
  if (sla === 'danger') return 'alert-triangle';
  return 'activity';
}

function getSlaStatusClass(sla) {
  if (sla === 'ok') return 'finalizacion';
  if (sla === 'danger') return 'danger';
  return 'actualizacion';
}

function syncFilterSelect(selectEl, values, activeValue, allLabel) {
  if (!selectEl) return '';
  const validSet = new Set(values);
  const nextValue = validSet.has(activeValue) ? activeValue : '';

  selectEl.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = allLabel;
  selectEl.appendChild(allOpt);

  for (const val of values) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = val;
    selectEl.appendChild(opt);
  }

  selectEl.value = nextValue;
  return nextValue;
}

function syncNocTabs() {
  document.querySelectorAll('#nocChips .filter-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.nocSla || '') === slaFilter);
  });
}

function updateNocTabCounts(stats) {
  const map = {
    '': stats.total,
    ok: stats.ok,
    danger: stats.danger,
  };
  document.querySelectorAll('#nocChips [data-noc-count]').forEach((el) => {
    const key = el.dataset.nocCount ?? '';
    el.textContent = String(map[key] ?? 0);
  });
}

function renderNocKpiCards(stats) {
  const container = $('nocKpiGrid');
  if (!container) return;

  const cards = [
    { sla: '', icon: 'clipboard-list', dark: false, value: stats.total, label: 'Total órdenes' },
    { sla: 'ok', icon: 'check-circle', dark: false, value: stats.ok, label: 'Con tiempo' },
    { sla: 'danger', icon: 'alert-triangle', dark: true, value: stats.danger, label: 'Vencidas' },
  ];

  container.innerHTML = cards
    .map((card) => {
      const isSelected = slaFilter === card.sla;
      return `<button type="button" class="kpi-card ${isSelected ? 'active' : ''}" data-noc-kpi="${escapeHtml(card.sla)}">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
          <span class="kpi-arrow">${renderIcon('chevron-right', 'icon-sm')}</span>
        </div>
        <div class="kpi-value">${card.value}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </button>`;
    })
    .join('');
}

function updateNocSyncInfo() {
  const infoEl = $('nocSyncInfo');
  if (!infoEl) return;

  if (isDisabled) {
    infoEl.textContent = 'SaePlus desactivado temporalmente';
    return;
  }
  if (isLoading && !orders.length) {
    infoEl.textContent = 'Consultando SaePlus…';
    return;
  }
  if (!fetchedAt) {
    infoEl.textContent = lastError ? 'Sin sincronizar con SaePlus' : 'Listo para sincronizar';
    return;
  }

  const timeLabel = new Date(fetchedAt).toLocaleTimeString('es-VE');
  const truncSuffix = truncated ? ` · Mostrando ${orders.length} de ${totalCount}` : '';
  infoEl.textContent = `Actualizado ${timeLabel} · ${orders.length} órdenes (auto cada 60s)${truncSuffix}`;
}

function updateNocBanner() {
  const banner = $('nocBanner');
  if (!banner) return;

  if (lastError && orders.length > 0) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>No se pudo actualizar SaePlus:</b> ${escapeHtml(lastError)}. Mostrando la última lista sincronizada.</span></span><button type="button" class="btn-action btn-update" data-action="noc-retry">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;
    return;
  }

  banner.className = 'banner';
  banner.innerHTML = '';
}

function setNotifPanelOpen(isOpen) {
  const panel = $('nocNotifPanel');
  const btn = $('btnNocNotif');
  if (panel) panel.classList.toggle('show', Boolean(isOpen));
  if (btn) btn.setAttribute('aria-expanded', String(Boolean(isOpen)));
}

export function renderNocNotifications() {
  renderNotificationCenter();
}

export function getNocUnreadOrders() {
  return getNocUnreadOrdersList();
}

function renderNocRow(order) {
  const statusClass = getSlaStatusClass(order.sla);
  const iconName = getSlaIcon(order.sla);
  const orderIdAttr = escapeHtml(getOrderKey(order));
  const isSelected = selectedOrderId && selectedOrderId === getOrderKey(order);
  const locationText = [order.franquicia, order.ciudad, order.sector].filter(Boolean).join(' · ');
  const obsPreview = order.observacion
    ? `<div class="noc-obs-preview" title="${escapeHtml(order.observacion)}">${escapeHtml(order.observacion)}</div>`
    : '';

  const metaParts = [];
  if (order.nroContrato) metaParts.push(`<span>Abonado: <b>${escapeHtml(order.nroContrato)}</b></span>`);
  if (order.cliente) metaParts.push(`<span>${escapeHtml(order.cliente)}</span>`);
  if (locationText) metaParts.push(`<span>Ubicación: ${escapeHtml(locationText)}</span>`);
  if (order.hasRejections) metaParts.push('<span class="badge dup">Con rechazos</span>');

  const tipoLabel = [order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || '—';
  const grupoLabel = order.grupoTrabajo || 'Sin asignar';
  const tiempoText = escapeHtml(formatElapsedMinutes(order.tiempoTranscurrido) || '—');
  const fechaDisplay = order.fechaOrden
    ? order.horaOrden
      ? `${order.fechaOrden} · ${order.horaOrden}`
      : order.fechaOrden
    : '';

  return `<div class="noc-row ${isSelected ? 'selected' : ''}" data-noc-order="${orderIdAttr}">
    <div class="report-main-cell">
      <div class="report-icon-box ${statusClass}">${renderIcon(iconName, 'icon-sm')}</div>
      <div class="report-main-text">
        <div class="report-title-line">
          <span class="ticket-id">${escapeHtml(order.nroOrden || '—')}</span>
          <span class="report-title">${escapeHtml(tipoLabel)}</span>
        </div>
        <div class="report-sub">${metaParts.join('')}</div>
        ${obsPreview}
      </div>
    </div>
    <div class="report-node" title="${escapeHtml(grupoLabel)}">${escapeHtml(grupoLabel)}</div>
    <div>
      <span class="status-pill ${statusClass}">
        <span class="status-dot"></span>
        <span>${escapeHtml(order.slaLabel || 'Sin indicador')}</span>
      </span>
      <div class="noc-status-sub">${escapeHtml(order.statusOrden || '—')}</div>
    </div>
    <div class="report-date">
      <div>${tiempoText}</div>
      ${fechaDisplay ? `<div class="noc-status-sub">${escapeHtml(fechaDisplay)}</div>` : ''}
    </div>
    <div class="row-actions">
      <button type="button" class="btn-action btn-ticket" data-action="noc-detail" data-noc-order="${orderIdAttr}">
        ${renderIcon('search', 'icon-xs')}Ver detalle
      </button>
    </div>
  </div>`;
}

export function renderNocOrders() {
  const stats = computeNocOrderStats(orders);
  updateNocTabCounts(stats);
  renderNocKpiCards(stats);
  syncNocTabs();
  updateNocSyncInfo();
  updateNocBanner();

  const { franquicias, tipos } = extractNocFilterOptions(orders);
  franqFilter = syncFilterSelect($('nocFranq'), franquicias, franqFilter, 'Todas las franquicias');
  tipoFilter = syncFilterSelect($('nocTipo'), tipos, tipoFilter, 'Todos los tipos');

  const query = $('nocSearch') ? $('nocSearch').value : searchQuery;
  searchQuery = query;

  const filtered = filterNocOrders(orders, {
    sla: slaFilter,
    franquicia: franqFilter,
    tipo: tipoFilter,
    query,
  });

  const subtitle = $('nocSubtitle');
  if (subtitle) {
    subtitle.textContent = `${filtered.length} de ${orders.length} órdenes`;
  }

  const listEl = $('nocList');
  if (!listEl) return;

  if (isDisabled) {
    const atLine = disabledAt ? ` (${escapeHtml(disabledAt)})` : '';
    listEl.innerHTML = `<div class="integration-paused-notice">
      <strong>${renderIcon('lock', 'icon-sm')} SaePlus desactivado temporalmente</strong>
      <span>La integración con SaePlus fue pausada temporalmente${atLine} hasta nuevo aviso.</span>
    </div>`;
    return;
  }

  if (orders.length === 0 && isLoading) {
    listEl.innerHTML = '<div class="empty">Cargando órdenes técnicas desde SaePlus…</div>';
    return;
  }

  if (orders.length === 0 && lastError) {
    listEl.innerHTML = `<div class="empty noc-error-state">
      <div>No se pudieron cargar las órdenes de SaePlus: <b>${escapeHtml(lastError)}</b></div>
      <div class="mt-md">
        <button type="button" class="btn btn-compact" data-action="noc-retry">
          ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
        </button>
      </div>
    </div>`;
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty">Sin órdenes para mostrar con los filtros actuales.</div>';
    return;
  }

  const head = `<div class="noc-head">
    <span>Orden / Cliente</span>
    <span>Grupo</span>
    <span>SLA / Estado</span>
    <span>Tiempo</span>
    <span>Acción</span>
  </div>`;

  const visible = filtered.slice(0, visibleLimit);
  const rowsHtml = visible.map(renderNocRow).join('');
  const moreHtml =
    filtered.length > visibleLimit
      ? `<div class="panel-more-wrap"><button type="button" class="btn ghost w-full" data-action="noc-more">Ver más (${filtered.length - visibleLimit})</button></div>`
      : '';
  const footerHtml = `<div class="panel-footer"><span>Mostrando <b>${visible.length}</b> de <b>${filtered.length}</b> órdenes</span></div>`;

  listEl.innerHTML = head + rowsHtml + moreHtml + footerHtml;
}

export function closeNocOrderDetail() {
  $('nocDetailModal')?.classList.remove('show');
}

export function openNocOrderDetail(orderKey) {
  const cleanKey = String(orderKey ?? '').trim();
  const order = orders.find((o) => getOrderKey(o) === cleanKey);
  if (!order) return false;

  selectedOrderId = cleanKey;
  renderNocOrders();

  const titleEl = $('nocModalTitle');
  const subtitleEl = $('nocModalSubtitle');
  const metaEl = $('nocModalMeta');
  const obsEl = $('nocModalObs');

  if (titleEl) {
    titleEl.textContent = `Orden · ${order.nroOrden || order.idOrden}`;
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${[order.tipoOrden, order.detalleTipoOrden].filter(Boolean).join(' · ') || 'Orden técnica'} · ${order.slaLabel || 'Sin indicador'}`;
  }

  if (metaEl) {
    const items = [
      ['N° Orden', order.nroOrden || '—'],
      ['N° Abonado', order.nroContrato || '—'],
      ['Cliente', order.cliente || '—'],
      ['Estado', order.statusOrden || '—'],
      ['SLA', order.slaLabel || '—'],
      ['Franquicia', order.franquicia || '—'],
      ['Ciudad / Zona', order.ciudad || '—'],
      ['Barrio / Sector', order.sector || '—'],
      ['Grupo trabajo', order.grupoTrabajo || 'Sin asignar'],
      ['Fecha creación', order.fechaOrden ? (order.horaOrden ? `${order.fechaOrden} · ${order.horaOrden}` : order.fechaOrden) : '—'],
      ['Fecha compromiso', order.fechaCompromiso || '—'],
      ['Tiempo atención', order.tiempoAtencion || '—'],
      ['Tiempo transcurrido', formatElapsedMinutes(order.tiempoTranscurrido) || '—'],
      ['Razón', order.razon || '—'],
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

  $('nocDetailModal')?.classList.add('show');
  return true;
}

function setRefreshButtonBusy(busy) {
  const btn = $('btnNocRefresh');
  if (!btn) return;
  btn.disabled = busy;
}

function trackOrderNotifications(scopedOrders) {
  if (!hasBaseline) {
    hasBaseline = true;
    seenOrderIds = new Set(scopedOrders.map(getOrderKey).filter(Boolean));
    renderNocNotifications();
    return;
  }

  const newOnes = [];
  for (const order of scopedOrders) {
    const key = getOrderKey(order);
    if (key && !seenOrderIds.has(key)) {
      seenOrderIds.add(key);
      newOnes.push(order);
    }
  }

  if (newOnes.length > 0) {
    const currentUnread = getNocUnreadOrdersList();
    const existingKeys = new Set(currentUnread.map(getOrderKey));
    const dedupedNew = newOnes.filter((o) => !existingKeys.has(getOrderKey(o)));
    setNocUnreadOrders([...dedupedNew, ...currentUnread]);
    const latest = newOnes[0];
    void playSoundFn();
    void notifyOrdersPushFn(newOnes);
    showToast(
      newOnes.length === 1
        ? `Nueva orden NOC: ${latest.nroOrden || latest.idOrden}`
        : `${newOnes.length} nuevas órdenes NOC`,
      'bell'
    );
    return;
  }

  renderNocNotifications();
}

export async function loadNocOrders({ manual = false, forceRefresh = false } = {}) {
  if (isLoading) return false;

  isLoading = true;
  setRefreshButtonBusy(true);
  updateNocSyncInfo();
  if (!orders.length) {
    renderNocOrders();
    onDataUpdatedFn?.();
  }

  try {
    const res = await fetchOrdersFn(store.apiBaseUrl, { refresh: forceRefresh });
    if (res?.disabled === true) {
      orders = [];
      totalCount = 0;
      truncated = false;
      fetchedAt = '';
      lastError = '';
      isDisabled = true;
      disabledAt = res?.disabledAt ?? null;
      disabledBy = res?.disabledBy ?? null;
      hasBaseline = false;
      seenOrderIds = new Set();
      lastSyncMs = Date.now();
      isLoading = false;
      renderNocOrders();
      onDataUpdatedFn?.();
      if (manual) {
        showToast('SaePlus está desactivado temporalmente', 'lock');
      }
      return true;
    }
    isDisabled = false;
    disabledAt = null;
    disabledBy = null;
    const rawOrders = Array.isArray(res?.data) ? res.data : [];
    const queryTimestamp = String(res?.queriedAt || res?.fetchedAt || new Date().toISOString());
    const parsedRefMs = Date.parse(queryTimestamp);
    const referenceNowMs = Number.isFinite(parsedRefMs) ? parsedRefMs : null;
    const scopedOrders = sortNocOrdersNewestFirst(
      filterNocScopedOrders(rawOrders).map((order) =>
        normalizeNocOrderForView(order, { referenceNowMs })
      )
    );
    orders = scopedOrders;
    totalCount = scopedOrders.length;
    truncated = Boolean(res?.truncated);
    fetchedAt = queryTimestamp;
    lastSyncMs = Date.now();
    lastError = '';
    isLoading = false;
    trackOrderNotifications(scopedOrders);
    renderNocOrders();
    onDataUpdatedFn?.();
    if (manual) {
      showToast(`NOC actualizado · ${orders.length} orden(es)`, 'check-circle');
    }
    return true;
  } catch (err) {
    lastError = err instanceof Error && err.message ? err.message : 'Error al consultar SaePlus';
    isLoading = false;
    renderNocOrders();
    onDataUpdatedFn?.();
    if (manual) {
      showToast(lastError, 'alert-triangle');
    }
    return false;
  } finally {
    isLoading = false;
    setRefreshButtonBusy(false);
    updateNocSyncInfo();
  }
}

export function stopNocPolling() {
  if (pollHandle !== null) {
    pollHandle.stop();
    pollHandle = null;
  }
}

export function startNocPolling() {
  const stale = lastSyncMs === 0 || Date.now() - lastSyncMs >= activePollIntervalMs;
  if (stale && !isLoading) {
    void loadNocOrders({ manual: false, forceRefresh: false });
  } else {
    renderNocOrders();
  }

  if (pollHandle === null) {
    pollHandle = createBackgroundInterval(() => {
      if (!isLoading) {
        void loadNocOrders({ manual: false, forceRefresh: false });
      }
    }, activePollIntervalMs);
  }
}

export function resetNocViewState() {
  stopNocPolling();
  orders = [];
  totalCount = 0;
  truncated = false;
  fetchedAt = '';
  lastSyncMs = 0;
  lastError = '';
  isLoading = false;
  isDisabled = false;
  disabledAt = null;
  disabledBy = null;
  hasBaseline = false;
  seenOrderIds = new Set();
  slaFilter = '';
  franqFilter = '';
  tipoFilter = '';
  searchQuery = '';
  visibleLimit = NOC_PAGE_STEP;
  selectedOrderId = '';
  fetchOrdersFn = fetchNocOrdenes;
  activePollIntervalMs = NOC_POLL_INTERVAL_MS;
  onNavigateToNocFn = null;
  onDataUpdatedFn = null;
  playSoundFn = playNotificationSound;
  notifyOrdersPushFn = notifyNocOrdersPush;
  setNotifPanelOpen(false);
  resetNotificationCenterState();
}

function applySlaFilter(nextSla) {
  slaFilter = nextSla;
  visibleLimit = NOC_PAGE_STEP;
  renderNocOrders();
}

export function initNocView({
  fetchOrdersImpl = fetchNocOrdenes,
  pollIntervalMs = NOC_POLL_INTERVAL_MS,
  onNavigateToNoc = null,
  onDataUpdated = null,
  playSoundImpl = playNotificationSound,
  notifyOrdersPushImpl = notifyNocOrdersPush,
} = {}) {
  fetchOrdersFn = fetchOrdersImpl;
  activePollIntervalMs = Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : NOC_POLL_INTERVAL_MS;
  onNavigateToNocFn = typeof onNavigateToNoc === 'function' ? onNavigateToNoc : null;
  onDataUpdatedFn = typeof onDataUpdated === 'function' ? onDataUpdated : null;
  playSoundFn = typeof playSoundImpl === 'function' ? playSoundImpl : playNotificationSound;
  notifyOrdersPushFn =
    typeof notifyOrdersPushImpl === 'function' ? notifyOrdersPushImpl : notifyNocOrdersPush;

  renderNocNotifications();

  $('nocSearch')?.addEventListener('input', (event) => {
    searchQuery = event.target.value || '';
    visibleLimit = NOC_PAGE_STEP;
    renderNocOrders();
  });

  $('nocFranq')?.addEventListener('change', (event) => {
    franqFilter = event.target.value || '';
    visibleLimit = NOC_PAGE_STEP;
    renderNocOrders();
  });

  $('nocTipo')?.addEventListener('change', (event) => {
    tipoFilter = event.target.value || '';
    visibleLimit = NOC_PAGE_STEP;
    renderNocOrders();
  });

  $('nocChips')?.addEventListener('click', (event) => {
    const btn = event.target.closest('.filter-btn');
    if (!btn) return;
    applySlaFilter(btn.dataset.nocSla || '');
  });

  $('nocKpiGrid')?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-noc-kpi]');
    if (!btn) return;
    applySlaFilter(btn.dataset.nocKpi || '');
  });

  $('btnNocRefresh')?.addEventListener('click', () => {
    void loadNocOrders({ manual: true, forceRefresh: true });
  });

  $('nocBanner')?.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'noc-retry') {
      void loadNocOrders({ manual: true, forceRefresh: true });
    }
  });

  $('nocList')?.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'noc-retry') {
      void loadNocOrders({ manual: true, forceRefresh: true });
      return;
    }

    if (actionEl?.dataset.action === 'noc-more') {
      visibleLimit += NOC_PAGE_STEP;
      renderNocOrders();
      return;
    }

    const orderTarget = event.target.closest('[data-noc-order]');
    if (orderTarget) {
      openNocOrderDetail(orderTarget.dataset.nocOrder);
    }
  });

  $('btnNocNotif')?.addEventListener('click', (event) => {
    event.stopPropagation?.();
    const isOpen = $('nocNotifPanel')?.classList.contains('show');
    setNotifPanelOpen(!isOpen);
  });

  $('btnNocNotifClear')?.addEventListener('click', () => {
    clearAllUnreadNotifications();
  });

  $('btnNocNotifGoNoc')?.addEventListener('click', () => {
    setNotifPanelOpen(false);
    onNavigateToNocFn?.();
  });

  $('nocNotifList')?.addEventListener('click', (event) => {
    const item = event.target.closest('[data-notif-order]');
    if (!item) return;
    const key = item.dataset.notifOrder;
    setNocUnreadOrders(getNocUnreadOrdersList().filter((o) => getOrderKey(o) !== key));
    setNotifPanelOpen(false);
    onNavigateToNocFn?.();
    openNocOrderDetail(key);
  });

  $('btnCloseNocModal')?.addEventListener('click', closeNocOrderDetail);
  $('btnCloseNocModalFooter')?.addEventListener('click', closeNocOrderDetail);
  $('btnCopyNocOrder')?.addEventListener('click', () => {
    const order = orders.find((o) => getOrderKey(o) === selectedOrderId);
    if (order) {
      copyText(formatNocOrderSummary(order));
    }
  });

  if (!docListenersBound && typeof document !== 'undefined') {
    docListenersBound = true;
    document.addEventListener('click', (event) => {
      const wrap = $('nocNotifWrap');
      if (
        $('nocNotifPanel')?.classList.contains('show') &&
        wrap &&
        !wrap.contains(event.target)
      ) {
        setNotifPanelOpen(false);
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if ($('nocDetailModal')?.classList.contains('show')) {
          closeNocOrderDetail();
        }
        if ($('nocNotifPanel')?.classList.contains('show')) {
          setNotifPanelOpen(false);
        }
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState !== 'hidden' &&
        pollHandle !== null &&
        !isLoading &&
        Date.now() - lastSyncMs >= activePollIntervalMs
      ) {
        void loadNocOrders({ manual: false, forceRefresh: false });
      }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', () => {
        if (pollHandle !== null && !isLoading) {
          void loadNocOrders({ manual: false, forceRefresh: false });
        }
      });
    }
  }
}
