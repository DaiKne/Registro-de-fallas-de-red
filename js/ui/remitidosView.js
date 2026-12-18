import { REMITIDOS_NOTIF_POLL_INTERVAL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import { fetchDerivaciones, fetchNotificaciones } from '../services/api.js';
import { createBackgroundInterval } from '../services/backgroundKeepAlive.js';
import { getConsolidated, store } from '../state/store.js';
import { $, showToast, syncMonthSelectOptions } from './dom.js';
import { renderIcon } from './icons.js';
import {
  addOperacionesAlerts,
  dismissOperacionesAlert,
} from './notificationCenter.js';
import { notifyOperacionesUpdatePush } from './pushNotifications.js';
import { playNotificationSound } from './sound.js';

const ESTADO_META = Object.freeze({
  PENDIENTE: { label: 'Pendiente', cls: 'rem-pendiente' },
  EN_PROCESO: { label: 'Recibido', cls: 'rem-en-proceso' },
  RESUELTO: { label: 'Finalizado', cls: 'rem-resuelto' },
});

let allDerivaciones = [];
let providedStats = null;
let lastError = '';
let isLoading = false;
let hasLoaded = false;

let estadoFilter = '';
let areaFilter = '';
let monthFilter = '';
let searchQuery = '';
let selectedId = 0;
let requestEpoch = 0;

let pollHandle = null;
let isPollingNotifs = false;
let hasNotifBaseline = false;
let lastNotifId = 0;
let seenNotifIds = new Set();
let activeNotifPollIntervalMs = REMITIDOS_NOTIF_POLL_INTERVAL_MS;

let fetchDerivacionesFn = fetchDerivaciones;
let fetchNotificacionesFn = fetchNotificaciones;
let onOpenTicketFn = null;
let onNavigateToRemitidosFn = null;
let playSoundFn = playNotificationSound;
let notifyOperacionesPushFn = notifyOperacionesUpdatePush;

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

function getDerivacionMonthKey(item) {
  const ref = String(item?.fechaDerivacion || item?.fechaInicio || '').trim();
  const key = ref.slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? key : '';
}

function getEstadoMeta(estado) {
  const clean = String(estado || '').trim().toUpperCase();
  return ESTADO_META[clean] || { label: clean || 'Pendiente', cls: 'rem-pendiente' };
}

function syncAreaFilterOptions() {
  const selectEl = $('remitidosAreaFilter');
  if (!selectEl) return '';

  const areaSet = new Set();
  for (const item of allDerivaciones) {
    const area = String(item?.areaDerivada || '').trim();
    if (area) areaSet.add(area);
  }
  const areas = Array.from(areaSet).sort((a, b) => a.localeCompare(b, 'es'));
  const nextVal = areaSet.has(areaFilter) ? areaFilter : '';

  selectEl.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = 'Todas las áreas';
  selectEl.appendChild(allOpt);

  for (const area of areas) {
    const opt = document.createElement('option');
    opt.value = area;
    opt.textContent = area;
    selectEl.appendChild(opt);
  }

  selectEl.value = nextVal;
  return nextVal;
}

function syncMonthFilterOptions() {
  const selectEl = $('remitidosMonth');
  if (!selectEl) return '';

  const monthSet = new Set();
  for (const item of allDerivaciones) {
    const key = getDerivacionMonthKey(item);
    if (key) monthSet.add(key);
  }
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  return syncMonthSelectOptions(selectEl, months, {
    selectedValue: monthFilter,
    allLabel: 'Todos los meses',
    allPosition: 'first',
  });
}

function filterBaseDerivaciones({ month = '', area = '', query = '' } = {}) {
  const cleanMonth = String(month ?? '').trim();
  const cleanArea = String(area ?? '').trim();
  const words = normalizeSearchText(query).split(' ').filter(Boolean);

  return allDerivaciones.filter((item) => {
    if (cleanMonth && getDerivacionMonthKey(item) !== cleanMonth) {
      return false;
    }
    if (cleanArea && String(item?.areaDerivada || '').trim() !== cleanArea) {
      return false;
    }
    if (words.length > 0) {
      const haystack = normalizeSearchText(
        [
          item?.idEvento,
          item?.correlativo,
          item?.tipoFalla,
          item?.olt,
          item?.cajaNap,
          item?.ticket,
          item?.tecnicoNombre,
          item?.recibidoPorNombre,
          item?.areaDerivada,
          item?.remitidoPor,
          item?.observacionDerivacion,
          item?.observacionArea,
          item?.comentarioPorNombre,
          item?.estado,
        ].join(' ')
      );
      if (!words.every((word) => haystack.includes(word))) {
        return false;
      }
    }
    return true;
  });
}

function computeStatsFromList(items = []) {
  let pendiente = 0;
  let enProceso = 0;
  let resuelto = 0;
  for (const item of items) {
    const est = String(item?.estado || '').trim().toUpperCase();
    if (est === 'PENDIENTE') pendiente += 1;
    else if (est === 'EN_PROCESO') enProceso += 1;
    else if (est === 'RESUELTO') resuelto += 1;
  }
  return {
    total: items.length,
    pendiente,
    enProceso,
    resuelto,
  };
}

function resolveDisplayStats(baseFiltered) {
  if (
    providedStats &&
    !monthFilter &&
    !areaFilter &&
    !String(searchQuery || '').trim()
  ) {
    return providedStats;
  }
  return computeStatsFromList(baseFiltered);
}

function renderRemitidosKpis(stats) {
  const container = $('remitidosKpiGrid');
  if (!container) return;

  const cards = [
    {
      estado: '',
      icon: 'send',
      dark: false,
      value: stats.total,
      label: 'Total remitidos',
    },
    {
      estado: 'PENDIENTE',
      icon: 'clock',
      dark: false,
      value: stats.pendiente,
      label: 'Pendientes',
    },
    {
      estado: 'EN_PROCESO',
      icon: 'activity',
      dark: true,
      value: stats.enProceso,
      label: 'Recibidos',
    },
    {
      estado: 'RESUELTO',
      icon: 'check-circle',
      dark: false,
      value: stats.resuelto,
      label: 'Finalizados',
    },
  ];

  container.innerHTML = cards
    .map((card) => {
      const isSelected = estadoFilter === card.estado;
      return `<button type="button" class="kpi-card ${isSelected ? 'active' : ''}" data-rem-kpi="${escapeHtml(card.estado)}">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
          <span class="kpi-arrow">${renderIcon('chevron-right', 'icon-sm')}</span>
        </div>
        <div class="kpi-value">${Number(card.value) || 0}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </button>`;
    })
    .join('');
}

function updateChipCounts(stats) {
  const map = {
    '': stats.total,
    PENDIENTE: stats.pendiente,
    EN_PROCESO: stats.enProceso,
    RESUELTO: stats.resuelto,
  };
  document.querySelectorAll('#remitidosChips [data-rem-count]').forEach((el) => {
    const key = el.dataset.remCount ?? '';
    el.textContent = String(map[key] ?? 0);
  });
  document.querySelectorAll('#remitidosChips [data-rem-estado]').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.remEstado ?? '') === estadoFilter);
  });
}

function updateSyncInfo() {
  const infoEl = $('remitidosSyncInfo');
  if (!infoEl) return;

  if (isLoading && !hasLoaded) {
    infoEl.textContent = 'Consultando remitidos…';
    return;
  }
  if (lastError && !hasLoaded) {
    infoEl.textContent = 'Error al cargar remitidos';
    return;
  }
  infoEl.textContent = `${allDerivaciones.length} evento(s) remitido(s)`;
}

function updateBanner() {
  const banner = $('remitidosBanner');
  if (!banner) return;
  if (lastError && allDerivaciones.length > 0) {
    banner.className = 'banner warn show';
    banner.innerHTML = `<span class="banner-inner">${renderIcon('alert-triangle', 'icon-sm')}<span><b>No se pudieron actualizar los remitidos:</b> ${escapeHtml(lastError)}.</span></span><button type="button" class="btn-action btn-update" data-action="remitidos-retry">${renderIcon('refresh', 'icon-xs')}Reintentar</button>`;
    return;
  }
  banner.className = 'banner';
  banner.innerHTML = '';
}

function resolveComentarioTimestamp(item) {
  const explicit = String(item?.comentarioAt || '').trim();
  if (explicit) return explicit;
  if (String(item?.observacionArea || '').trim()) {
    return String(item?.registroAreaDerivada || '').trim();
  }
  return '';
}

function formatCompactTimestamp(rawTimestamp) {
  const clean = String(rawTimestamp ?? '').trim();
  if (!clean) return '';
  const timeMatch = clean.match(/\b(\d{2}:\d{2})(?::\d{2})?\b/);
  const dateMatch = clean.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const timePart = timeMatch ? timeMatch[1] : clean;
  const datePart = dateMatch ? `${dateMatch[3]}/${dateMatch[2]}` : '';
  return datePart ? `${timePart} · ${datePart}` : timePart;
}

function renderRemitidoRow(item) {
  const meta = getEstadoMeta(item.estado);
  const isSelected = selectedId > 0 && selectedId === Number(item.id);
  const areaLabel = item.areaDerivada || 'Sin área';
  const tecnicoSub = item.tecnicoNombre ? `${areaLabel} · ${item.tecnicoNombre}` : areaLabel;
  const previewNoc = item.observacionDerivacion
    ? `<div class="noc-obs-preview" title="${escapeHtml(item.observacionDerivacion)}"><b>NOC:</b> ${escapeHtml(item.observacionDerivacion)}</div>`
    : '';
  const commentText = String(item.observacionArea ?? '').trim();
  const commentTime = resolveComentarioTimestamp(item);
  const commentSubParts = [
    commentTime ? formatCompactTimestamp(commentTime) : '',
    item.comentarioPorNombre || '',
  ].filter(Boolean);
  const commentSubHtml =
    commentSubParts.length > 0
      ? `<div class="noc-status-sub">${escapeHtml(commentSubParts.join(' · '))}</div>`
      : '';
  const commentCellHtml = commentText
    ? `<div class="rem-comment-cell" title="${escapeHtml(commentText)}"><div>${escapeHtml(commentText)}</div>${commentSubHtml}</div>`
    : `<div class="rem-comment-cell"><span class="rem-time-empty">Sin comentarios</span></div>`;

  const recibidoSub = item.recibidoPorNombre ? `Por: ${item.recibidoPorNombre}` : '';

  return `<div class="remitidos-row ${isSelected ? 'selected' : ''}" data-rem-id="${Number(item.id)}">
    <div class="report-main-cell">
      <div class="report-icon-box ${meta.cls}">${renderIcon('send', 'icon-sm')}</div>
      <div class="report-main-text">
        <div class="report-title-line">
          <span class="ticket-id">${escapeHtml(item.idEvento || item.correlativo || '—')}</span>
          <span class="report-title">${escapeHtml(item.tipoFalla || '—')}</span>
        </div>
        <div class="report-sub">
          ${item.olt ? `<span>Equipo: <b>${escapeHtml(item.olt)}</b></span>` : ''}
          <span>Área: ${escapeHtml(tecnicoSub)}</span>
          ${item.remitidoPor ? `<span>Remitió: ${escapeHtml(item.remitidoPor)}</span>` : ''}
          ${item.ticket ? `<span>Ticket: ${escapeHtml(item.ticket)}</span>` : ''}
        </div>
        ${previewNoc}
      </div>
    </div>
    ${commentCellHtml}
    <div class="report-date">${escapeHtml(item.fechaDerivacion || '—')}</div>
    ${formatRemitidoHoraCell(item.vistoAt, 'Sin ver')}
    ${formatRemitidoHoraCell(resolveRecibidoTimestamp(item), 'Pendiente', recibidoSub)}
    <div>
      <span class="status-pill ${meta.cls}" data-estado="${escapeHtml(item.estado || '')}">
        <span class="status-dot"></span>
        <span>${escapeHtml(meta.label)}</span>
      </span>
    </div>
    <div class="row-actions">
      <button type="button" class="btn-action btn-ticket" data-action="remitido-detail" data-rem-id="${Number(item.id)}">
        ${renderIcon('search', 'icon-xs')}Ver detalle
      </button>
    </div>
  </div>`;
}

function resolveRecibidoTimestamp(item) {
  const explicit = String(item?.recibidoAt || '').trim();
  if (explicit) return explicit;
  const est = String(item?.estado || '').trim().toUpperCase();
  if (est === 'EN_PROCESO' || est === 'RESUELTO') {
    return String(item?.registroAreaDerivada || '').trim();
  }
  return '';
}

function formatRemitidoHoraCell(rawTimestamp, emptyLabel, extraSub = '') {
  const clean = String(rawTimestamp ?? '').trim();
  if (!clean) {
    return `<div><span class="rem-time-empty">${escapeHtml(emptyLabel)}</span></div>`;
  }
  const timeMatch = clean.match(/\b(\d{2}:\d{2})(?::\d{2})?\b/);
  const dateMatch = clean.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const primary = timeMatch ? timeMatch[1] : clean;
  const datePart = dateMatch ? `${dateMatch[3]}/${dateMatch[2]}` : '';
  const sub = [datePart, extraSub].filter(Boolean).join(' · ');
  return `<div class="rem-time-cell" title="${escapeHtml(clean)}">
    <div>${escapeHtml(primary)}</div>
    ${sub ? `<div class="noc-status-sub">${escapeHtml(sub)}</div>` : ''}
  </div>`;
}

/**
 * Sets in-memory remitted derivations and optional aggregate KPIs (test & preload helper).
 */
export function setRemitidosData(items = [], stats = null) {
  allDerivaciones = Array.isArray(items) ? [...items] : [];
  if (stats && typeof stats === 'object') {
    providedStats = {
      total: Number(stats.total ?? allDerivaciones.length),
      pendiente: Number(stats.pendiente ?? 0),
      enProceso: Number(stats.enProceso ?? 0),
      resuelto: Number(stats.resuelto ?? 0),
    };
  } else {
    providedStats = null;
  }
  hasLoaded = true;
  lastError = '';
}

/**
 * Renders KPIs, filters, and the remitted events table in #pRemitidos.
 */
export function renderRemitidosView() {
  areaFilter = syncAreaFilterOptions();
  monthFilter = syncMonthFilterOptions();

  const searchInput = $('remitidosSearch');
  if (searchInput) {
    searchQuery = searchInput.value || '';
  }

  const baseFiltered = filterBaseDerivaciones({
    month: monthFilter,
    area: areaFilter,
    query: searchQuery,
  });

  const stats = resolveDisplayStats(baseFiltered);
  renderRemitidosKpis(stats);
  updateChipCounts(stats);
  updateSyncInfo();
  updateBanner();

  const filtered = estadoFilter
    ? baseFiltered.filter(
        (item) => String(item?.estado || '').trim().toUpperCase() === estadoFilter
      )
    : baseFiltered;

  const subtitleEl = $('remitidosSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${filtered.length} de ${allDerivaciones.length} remitidos`;
  }

  const listEl = $('remitidosList');
  if (!listEl) return;

  if (allDerivaciones.length === 0 && isLoading) {
    listEl.innerHTML = '<div class="empty">Cargando eventos remitidos…</div>';
    return;
  }

  if (allDerivaciones.length === 0 && lastError) {
    listEl.innerHTML = `<div class="empty noc-error-state">
      <div>No se pudieron cargar los remitidos: <b>${escapeHtml(lastError)}</b></div>
      <div class="mt-md">
        <button type="button" class="btn btn-compact" data-action="remitidos-retry">
          ${renderIcon('refresh', 'icon-xs')}<span>Reintentar</span>
        </button>
      </div>
    </div>`;
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML =
      '<div class="empty">Sin eventos remitidos con los filtros actuales.</div>';
    return;
  }

  const head = `<div class="remitidos-head">
    <span>Evento</span>
    <span>Comentarios de Operaciones</span>
    <span>Fecha de remisión</span>
    <span>Hora de visto</span>
    <span>Hora de recibido</span>
    <span>Estado</span>
    <span>Acción</span>
  </div>`;

  const rowsHtml = filtered.map(renderRemitidoRow).join('');
  const footerHtml = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${allDerivaciones.length}</b> remitido(s)</span></div>`;

  listEl.innerHTML = head + rowsHtml + footerHtml;
}

/**
 * Closes the remitted event detail modal.
 */
export function closeRemitidoDetailModal() {
  $('remitidoDetailModal')?.classList.remove('show');
}

/**
 * Opens #remitidoDetailModal for a remitted derivation ID, showing NOC and technician fields safely.
 */
export function openRemitidoDetailModal(derivacionId) {
  const numId = Number(derivacionId);
  const item = allDerivaciones.find((entry) => Number(entry.id) === numId);
  if (!item) return false;

  selectedId = numId;
  renderRemitidosView();

  const meta = getEstadoMeta(item.estado);
  const titleEl = $('remDetailTitle');
  const subtitleEl = $('remDetailSubtitle');
  const nocMetaEl = $('remDetailNocMeta');
  const obsDerivacionEl = $('remDetailObsDerivacion');
  const techMetaEl = $('remDetailTechMeta');
  const obsAreaEl = $('remDetailObsArea');
  const ticketBtn = $('btnRemDetailTicket');

  if (titleEl) {
    titleEl.textContent = `Remisión · ${item.idEvento || item.correlativo || `#${item.id}`}`;
  }
  if (subtitleEl) {
    subtitleEl.textContent = `${item.tipoFalla || 'Incidencia'} en ${item.olt || '—'} · ${meta.label}`;
  }

  if (nocMetaEl) {
    const tarjetaPon =
      [item.tarjeta ? `T:${item.tarjeta}` : '', item.pon ? `P:${item.pon}` : '']
        .filter(Boolean)
        .join(' / ') || '—';
    const nocItems = [
      ['ID Evento', item.idEvento || item.correlativo || '—'],
      ['Tipo de falla', item.tipoFalla || '—'],
      ['Equipo / HUB / OLT', item.olt || '—'],
      ['Tarjeta / PON', tarjetaPon],
      ['Caja NAP', item.cajaNap || '—'],
      ['Coordenadas', item.coordenadas || '—'],
      ['Remitido por', item.remitidoPor || '—'],
      ['Fecha remisión', item.fechaDerivacion || '—'],
    ];
    nocMetaEl.innerHTML = nocItems
      .map(
        ([label, value]) => `<div class="noc-meta-item">
          <div class="noc-meta-label">${escapeHtml(label)}</div>
          <div class="noc-meta-value">${escapeHtml(value)}</div>
        </div>`
      )
      .join('');
  }

  if (obsDerivacionEl) {
    obsDerivacionEl.textContent =
      item.observacionDerivacion || 'Sin observación de remisión.';
  }

  if (techMetaEl) {
    const recibidoTs = resolveRecibidoTimestamp(item);
    const commentTs = resolveComentarioTimestamp(item);
    const techItems = [
      ['Estado técnico', meta.label],
      ['Área derivada', item.areaDerivada || '—'],
      ['Técnico asignado', item.tecnicoNombre || '—'],
      ['Recibido por', item.recibidoPorNombre || (recibidoTs ? 'Confirmado' : 'Pendiente')],
      ['Hora visto', item.vistoAt || 'Sin ver'],
      ['Hora recibido', recibidoTs || 'Pendiente'],
      ['Hora comentario', commentTs || 'Sin comentarios'],
      ['Registro de atención', item.registroAreaDerivada || 'Pendiente'],
    ];
    if (item.comentarioPorNombre) {
      techItems.push(['Comentario por', item.comentarioPorNombre]);
    }
    techMetaEl.innerHTML = techItems
      .map(
        ([label, value]) => `<div class="noc-meta-item">
          <div class="noc-meta-label">${escapeHtml(label)}</div>
          <div class="noc-meta-value">${escapeHtml(value)}</div>
        </div>`
      )
      .join('');
  }

  const obsAreaMetaEl = $('remDetailObsAreaMeta');
  if (obsAreaMetaEl) {
    const commentTs = resolveComentarioTimestamp(item);
    const metaParts = [commentTs, item.comentarioPorNombre || ''].filter(Boolean);
    obsAreaMetaEl.textContent = metaParts.join(' · ');
  }

  if (obsAreaEl) {
    obsAreaEl.textContent =
      item.observacionArea || 'Sin respuesta del área técnica aún.';
  }

  if (ticketBtn) {
    const hasTicket =
      Boolean(item.correlativo) &&
      getConsolidated().some((rec) => rec.corr === item.correlativo);
    ticketBtn.classList.toggle('is-hidden', !hasTicket);
    if (ticketBtn.dataset) {
      ticketBtn.dataset.corr = item.correlativo || '';
    }
  }

  $('remitidoDetailModal')?.classList.add('show');
  return true;
}

/**
 * Fetches remitted events from GET /api/derivaciones and updates the Remitidos view.
 */
export async function loadRemitidos({ manual = false } = {}) {
  if (isLoading) return false;

  const requestApiBase = store.apiBaseUrl;
  const epoch = requestEpoch;
  isLoading = true;
  const refreshBtn = $('btnRemitidosRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  updateSyncInfo();
  if (!allDerivaciones.length) {
    renderRemitidosView();
  }

  try {
    const res = await fetchDerivacionesFn(requestApiBase, { limit: 500 });
    if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
      return false;
    }
    setRemitidosData(res?.data || [], res?.stats || null);
    isLoading = false;
    renderRemitidosView();
    if (manual) {
      showToast(`Remitidos actualizados · ${allDerivaciones.length} registro(s)`, 'check-circle');
    }
    return true;
  } catch (err) {
    if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
      return false;
    }
    lastError =
      err instanceof Error && err.message ? err.message : 'Error al consultar remitidos';
    isLoading = false;
    renderRemitidosView();
    if (manual) {
      showToast(lastError, 'alert-triangle');
    }
    return false;
  } finally {
    if (epoch === requestEpoch) {
      isLoading = false;
      if (refreshBtn) refreshBtn.disabled = false;
      updateSyncInfo();
    }
  }
}

function applyEstadoSelection(nextEstado) {
  estadoFilter = String(nextEstado ?? '');
  renderRemitidosView();
}

/**
 * Polls GET /api/notificaciones for Operaciones -> NOC updates (recibida, finalizada, comentario).
 */
export async function pollOperacionesNotifications({ fromPush = false } = {}) {
  if (isPollingNotifs) return false;
  const requestApiBase = store.apiBaseUrl;
  const epoch = requestEpoch;
  isPollingNotifs = true;

  try {
    const res = await fetchNotificacionesFn(requestApiBase, {
      categoria: 'operaciones',
      destino: 'noc',
      ...(hasNotifBaseline && lastNotifId > 0 ? { sinceId: lastNotifId } : {}),
      limit: 100,
    });
    if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
      return false;
    }

    const items = Array.isArray(res?.data) ? res.data : [];
    const maxId = Number(res?.maxId ?? 0);

    if (!hasNotifBaseline) {
      hasNotifBaseline = true;
      const highestItem = items.reduce((max, it) => Math.max(max, Number(it?.id ?? 0)), 0);
      lastNotifId = Math.max(maxId, highestItem);
      for (const it of items) {
        const idNum = Number(it?.id ?? 0);
        if (idNum > 0) seenNotifIds.add(idNum);
      }
      return true;
    }

    const newItems = [];
    for (const item of items) {
      const idNum = Number(item?.id ?? 0);
      if (idNum > 0) {
        if (idNum > lastNotifId) lastNotifId = idNum;
        if (!seenNotifIds.has(idNum)) {
          seenNotifIds.add(idNum);
          newItems.push(item);
        }
      }
    }
    if (maxId > lastNotifId) {
      lastNotifId = maxId;
    }

    if (newItems.length > 0) {
      addOperacionesAlerts(newItems);
      void playSoundFn();
      if (!fromPush) {
        void notifyOperacionesPushFn(newItems);
      }
      const latest = newItems[0];
      showToast(
        newItems.length === 1
          ? latest.titulo || 'Actualización de Operaciones'
          : `${newItems.length} actualizaciones de Operaciones`,
        latest?.tipo === 'operaciones_finalizada' ? 'check-circle' : 'bell'
      );
      void loadRemitidos({ manual: false });
    }
    return true;
  } catch {
    return false;
  } finally {
    if (epoch === requestEpoch) {
      isPollingNotifs = false;
    }
  }
}

/**
 * Starts background polling for Operaciones -> NOC notifications.
 */
export function startRemitidosNotificationsPolling() {
  if (pollHandle === null) {
    pollHandle = createBackgroundInterval(() => {
      void pollOperacionesNotifications({ fromPush: false });
    }, activeNotifPollIntervalMs);
  }
  void pollOperacionesNotifications({ fromPush: false });
}

/**
 * Stops background polling for Operaciones -> NOC notifications.
 */
export function stopRemitidosNotificationsPolling() {
  if (pollHandle !== null) {
    pollHandle.stop();
    pollHandle = null;
  }
}

/**
 * Resets cached remitted derivations, filters, and modal state (used on logout / tests).
 */
export function resetRemitidosViewState() {
  stopRemitidosNotificationsPolling();
  requestEpoch += 1;
  allDerivaciones = [];
  providedStats = null;
  lastError = '';
  isLoading = false;
  hasLoaded = false;
  isPollingNotifs = false;
  hasNotifBaseline = false;
  lastNotifId = 0;
  seenNotifIds = new Set();
  estadoFilter = '';
  areaFilter = '';
  monthFilter = '';
  searchQuery = '';
  selectedId = 0;
  closeRemitidoDetailModal();
}

/**
 * Initializes event listeners for the Remitidos section and detail modal.
 */
export function initRemitidosView({
  onOpenTicket = null,
  onNavigateToRemitidos = null,
  fetchDerivacionesImpl = fetchDerivaciones,
  fetchNotificacionesImpl = fetchNotificaciones,
  pollIntervalMs = REMITIDOS_NOTIF_POLL_INTERVAL_MS,
  playSoundImpl = playNotificationSound,
  notifyOperacionesPushImpl = notifyOperacionesUpdatePush,
} = {}) {
  onOpenTicketFn = typeof onOpenTicket === 'function' ? onOpenTicket : null;
  onNavigateToRemitidosFn =
    typeof onNavigateToRemitidos === 'function' ? onNavigateToRemitidos : null;
  fetchDerivacionesFn =
    typeof fetchDerivacionesImpl === 'function' ? fetchDerivacionesImpl : fetchDerivaciones;
  fetchNotificacionesFn =
    typeof fetchNotificacionesImpl === 'function' ? fetchNotificacionesImpl : fetchNotificaciones;
  activeNotifPollIntervalMs =
    Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : REMITIDOS_NOTIF_POLL_INTERVAL_MS;
  playSoundFn = typeof playSoundImpl === 'function' ? playSoundImpl : playNotificationSound;
  notifyOperacionesPushFn =
    typeof notifyOperacionesPushImpl === 'function'
      ? notifyOperacionesPushImpl
      : notifyOperacionesUpdatePush;

  bindOnce($('remitidosKpiGrid'), 'click', (event) => {
    const kpiBtn = event.target.closest('[data-rem-kpi]');
    if (!kpiBtn) return;
    applyEstadoSelection(kpiBtn.dataset.remKpi || '');
  });

  bindOnce($('remitidosChips'), 'click', (event) => {
    const chipBtn = event.target.closest('[data-rem-estado]');
    if (!chipBtn) return;
    applyEstadoSelection(chipBtn.dataset.remEstado || '');
  });

  bindOnce($('remitidosAreaFilter'), 'change', (event) => {
    areaFilter = event.target.value || '';
    renderRemitidosView();
  });

  bindOnce($('remitidosMonth'), 'change', (event) => {
    monthFilter = event.target.value || '';
    renderRemitidosView();
  });

  bindOnce($('remitidosSearch'), 'input', (event) => {
    searchQuery = event.target.value || '';
    renderRemitidosView();
  });

  bindOnce($('btnRemitidosRefresh'), 'click', () => {
    void loadRemitidos({ manual: true });
  });

  bindOnce($('remitidosBanner'), 'click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'remitidos-retry') {
      void loadRemitidos({ manual: true });
    }
  });

  bindOnce($('remitidosList'), 'click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl?.dataset.action === 'remitidos-retry') {
      void loadRemitidos({ manual: true });
      return;
    }
    if (actionEl?.dataset.action === 'remitido-detail') {
      openRemitidoDetailModal(actionEl.dataset.remId);
      return;
    }
    const rowEl = event.target.closest('[data-rem-id]');
    if (rowEl) {
      openRemitidoDetailModal(rowEl.dataset.remId);
    }
  });

  bindOnce($('btnCloseRemDetailModal'), 'click', closeRemitidoDetailModal);
  bindOnce($('btnCloseRemDetailFooter'), 'click', closeRemitidoDetailModal);

  bindOnce($('btnRemDetailTicket'), 'click', () => {
    const item = allDerivaciones.find((entry) => Number(entry.id) === Number(selectedId));
    const corr = item?.correlativo || $('btnRemDetailTicket')?.dataset?.corr || '';
    if (!corr) return;
    closeRemitidoDetailModal();
    onOpenTicketFn?.(corr);
  });

  bindOnce($('nocNotifList'), 'click', (event) => {
    const item = event.target.closest('[data-notif-operaciones]');
    if (!item) return;
    dismissOperacionesAlert(item.dataset.notifOperaciones);
    $('nocNotifPanel')?.classList.remove('show');
    $('btnNocNotif')?.setAttribute('aria-expanded', 'false');
    onNavigateToRemitidosFn?.();
    const derivacionId = Number(item.dataset.derivacionId || 0);
    if (derivacionId > 0) {
      if (!openRemitidoDetailModal(derivacionId)) {
        void loadRemitidos({ manual: false }).then((ok) => {
          if (ok) openRemitidoDetailModal(derivacionId);
        });
      }
    }
  });

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('remitidoDetailModal')?.classList.contains('show')) {
        closeRemitidoDetailModal();
      }
    });
  }
}
