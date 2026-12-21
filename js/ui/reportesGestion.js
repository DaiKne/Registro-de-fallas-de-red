import { AUTH_ROLES } from '../config.js';
import { escapeHtml, formatFriendlyDate } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import { getStatusClass } from '../domain/records.js';
import { deleteRegistroEvent, updateRegistroEvent } from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { getConsolidated, store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

const ESTADO_LABELS = Object.freeze({
  INICIO: 'Inicio',
  ACTUALIZACION: 'Actualización',
  FINALIZACION: 'Finalización',
});

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

let statusFilter = 'all';
let editingCorr = null;
let isSaving = false;
let isDeleting = false;

let getRoleHandler = null;
let onReportesChangedHandler = null;
let onUnauthorizedHandler = null;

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

function isReportesTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'reportes';
}

function getSortedConsolidatedReports() {
  const list = Array.isArray(getConsolidated()) ? [...getConsolidated()] : [];
  return list.sort((a, b) => {
    const tA = new Date(a?.timestamp).getTime();
    const tB = new Date(b?.timestamp).getTime();
    const validA = !Number.isNaN(tA);
    const validB = !Number.isNaN(tB);
    if (validA && validB && tB !== tA) return tB - tA;
    if (validA !== validB) return validB ? 1 : -1;
    return Number(b?.corr || 0) - Number(a?.corr || 0);
  });
}

export function syncReportesGestionCountBadge(actorRole) {
  const countText = isSuperadmin(actorRole) ? String(getConsolidated().length) : '0';
  document.querySelectorAll?.('#gTabs [data-gcount]')?.forEach?.((el) => {
    if (el?.dataset?.gcount === 'reportes') {
      el.textContent = countText;
    }
  });
}

export function resetReportesGestionState() {
  statusFilter = 'all';
  editingCorr = null;
  isSaving = false;
  isDeleting = false;
  closeReporteEditModal();
  syncReportesGestionCountBadge('');
}

function populateCatalogSelect(selectEl, items, labelKey, currentValue, { emptyLabel = null } = {}) {
  if (!selectEl) return;
  selectEl.innerHTML = '';

  if (emptyLabel !== null) {
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = emptyLabel;
    selectEl.appendChild(emptyOpt);
  }

  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const label = String(item?.[labelKey] ?? '').trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const opt = document.createElement('option');
    opt.value = label;
    opt.textContent = label;
    selectEl.appendChild(opt);
  }

  const currentClean = String(currentValue ?? '').trim();
  if (currentClean && !seen.has(currentClean)) {
    const fallbackOpt = document.createElement('option');
    fallbackOpt.value = currentClean;
    fallbackOpt.textContent = currentClean;
    selectEl.appendChild(fallbackOpt);
  }

  selectEl.value = currentClean;
}

function populateEquipoDatalist(datalistEl, items) {
  if (!datalistEl) return;
  datalistEl.innerHTML = '';
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const desc = String(item?.descripcion ?? '').trim();
    if (!desc || seen.has(desc)) continue;
    seen.add(desc);
    const opt = document.createElement('option');
    opt.value = desc;
    datalistEl.appendChild(opt);
  }
}

export function closeReporteEditModal() {
  editingCorr = null;
  $('reporteEditModal')?.classList?.remove('show');
}

export function openReporteEditModal(corr, actorRole) {
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para editar reportes', 'alert-triangle');
    return false;
  }

  const cleanCorr = String(corr ?? '').trim();
  const item = getConsolidated().find((entry) => String(entry?.corr ?? '').trim() === cleanCorr);
  if (!item) return false;

  editingCorr = cleanCorr;

  populateCatalogSelect(
    $('repEditAnalista'),
    store.catalogs?.analistas,
    'nombre',
    item.analista,
    { emptyLabel: '-- Sin asignar --' }
  );
  populateCatalogSelect(
    $('repEditTipoFalla'),
    store.catalogs?.tiposFalla,
    'descripcion',
    item.tipoFalla
  );
  populateEquipoDatalist($('repEditOltList'), store.catalogs?.equipos);

  const titleEl = $('repEditTitle');
  if (titleEl) {
    titleEl.textContent = `Editar reporte ${item.id || `#${cleanCorr}`}`;
  }
  const subtitleEl = $('repEditSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = [item.tipoFalla, item.olt, formatFriendlyDate(item.timestamp)]
      .filter(Boolean)
      .join(' · ');
  }

  const estadoEl = $('repEditEstado');
  if (estadoEl) {
    const est = String(item.estado || 'INICIO').trim().toUpperCase();
    estadoEl.value = ESTADO_LABELS[est] ? est : 'INICIO';
  }
  const oltEl = $('repEditOlt');
  if (oltEl) oltEl.value = String(item.olt || '');
  const tarjetaEl = $('repEditTarjeta');
  if (tarjetaEl) tarjetaEl.value = String(item.tarjeta || '');
  const ponEl = $('repEditPon');
  if (ponEl) ponEl.value = String(item.pon || '');
  const cajaEl = $('repEditCajaNap');
  if (cajaEl) cajaEl.value = String(item.cajaNap || '');
  const coordEl = $('repEditCoordenadas');
  if (coordEl) coordEl.value = String(item.coordenadasNap || '');
  const ticketEl = $('repEditTicket');
  if (ticketEl) ticketEl.value = String(item.ticket || '');
  const usersEl = $('repEditUsuarios');
  if (usersEl) {
    usersEl.value =
      item.usuarios !== null && item.usuarios !== undefined && item.usuarios !== ''
        ? String(item.usuarios)
        : '';
  }
  const tiempoEl = $('repEditTiempo');
  if (tiempoEl) tiempoEl.value = String(item.tiempoAfectacion || '');
  const obsEl = $('repEditObservacion');
  if (obsEl) obsEl.value = String(item.observacion || '');

  $('reporteEditModal')?.classList?.add('show');
  estadoEl?.focus?.();
  return true;
}

export function renderReportesGestion(actorRole) {
  const listEl = $('gList');
  if (!isSuperadmin(actorRole)) {
    syncReportesGestionCountBadge(actorRole);
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">No tienes permisos para gestionar los reportes de incidencias.</div>';
    }
    return;
  }

  syncReportesGestionCountBadge(actorRole);

  const reports = getSortedConsolidatedReports();
  const finalizadosCount = reports.filter(
    (item) => String(item?.estado || '').trim().toUpperCase() === 'FINALIZACION'
  ).length;
  const activeCount = reports.length - finalizadosCount;

  const titleEl = $('gSectionTitle');
  if (titleEl) titleEl.textContent = 'Reportes';

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${reports.length} reportes (${activeCount} activos · ${finalizadosCount} finalizados)`;
  }

  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = 'Buscar reporte por ID, falla, equipo, ticket, analista u observación...';
  }

  if (!listEl) return;

  const chipsHtml = `<div class="gestion-rem-filter-bar" role="group" aria-label="Filtrar estado de reportes">
    <button type="button" class="btn-chip${statusFilter === 'all' ? ' active' : ''}" data-rep-status="all">Todos (${reports.length})</button>
    <button type="button" class="btn-chip${statusFilter === 'active' ? ' active' : ''}" data-rep-status="active">Activos (${activeCount})</button>
    <button type="button" class="btn-chip${statusFilter === 'finalizado' ? ' active' : ''}" data-rep-status="finalizado">Finalizados (${finalizadosCount})</button>
  </div>`;

  const byStatus = reports.filter((item) => {
    const isFin = String(item?.estado || '').trim().toUpperCase() === 'FINALIZACION';
    if (statusFilter === 'active') return !isFin;
    if (statusFilter === 'finalizado') return isFin;
    return true;
  });

  const query = normalizeSearchText(searchInput?.value || '');
  const filtered = query
    ? byStatus.filter((item) => {
        const haystack = normalizeSearchText(
          [
            item.id,
            item.corr,
            item.tipoFalla,
            item.olt,
            item.analista,
            item.ticket,
            item.cajaNap,
            item.observacion,
            item.observacionActualizacion,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return haystack.includes(query);
      })
    : byStatus;

  if (!filtered.length) {
    const emptyMsg =
      reports.length === 0
        ? 'No hay reportes registrados.'
        : 'No se encontraron reportes con ese filtro.';
    listEl.innerHTML = `${chipsHtml}<div class="empty">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  const head = `<div class="gestion-head">
    <span>Evento</span>
    <span>Detalle / Estado</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = filtered
    .map((item) => {
      const safeCorr = escapeHtml(item?.corr || '');
      const eventId = item?.id || `#${item?.corr || ''}`;
      const estado = String(item?.estado || 'INICIO').trim().toUpperCase();
      const statusClass = getStatusClass(estado);
      const statusLabel = ESTADO_LABELS[estado] || estado;
      const dateStr = [item?.fecha, item?.hora].filter(Boolean).join(' ') || formatFriendlyDate(item?.timestamp);
      const infoLine = [
        item?.olt ? `OLT: ${item.olt}` : '',
        item?.analista ? `Analista: ${item.analista}` : '',
        dateStr || '',
        item?.ticket ? `Ticket: ${item.ticket}` : '',
        item?.usuarios !== '' && item?.usuarios !== null && item?.usuarios !== undefined
          ? `Usuarios: ${item.usuarios}`
          : '',
        item?.tiempoAfectacion ? `T. afectación: ${item.tiempoAfectacion}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const obsPreview = item?.observacion || '';

      return `<div class="gestion-row gestion-rem-row" data-rep-gestion-corr="${safeCorr}">
        <div class="gestion-id">${escapeHtml(eventId)}</div>
        <div class="gestion-rem-content">
          <div class="gestion-main">
            <span class="gestion-label">${escapeHtml(item?.tipoFalla || 'Incidencia NOC')}</span>
            <span class="status-pill ${escapeHtml(statusClass)}"><span class="status-dot"></span><span>${escapeHtml(statusLabel)}</span></span>
          </div>
          ${infoLine ? `<div class="gestion-rem-sub">${escapeHtml(infoLine)}</div>` : ''}
          ${obsPreview ? `<div class="gestion-rem-sub">${escapeHtml(obsPreview)}</div>` : ''}
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-update" data-rep-gestion-edit="${safeCorr}">
            ${renderIcon('edit', 'icon-xs')}Editar
          </button>
          <button type="button" class="btn-action btn-danger" data-rep-gestion-delete="${safeCorr}">
            ${renderIcon('trash', 'icon-xs')}Eliminar
          </button>
        </div>
      </div>`;
    })
    .join('');

  const footer = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${reports.length}</b></span></div>`;
  listEl.innerHTML = chipsHtml + head + rowsHtml + footer;
}

async function handleSaveReporteEdit(actorRole) {
  if (isSaving || editingCorr === null) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para editar reportes', 'alert-triangle');
    return;
  }

  const tipoFalla = String($('repEditTipoFalla')?.value ?? '').trim();
  const olt = String($('repEditOlt')?.value ?? '').trim();
  const observacion = String($('repEditObservacion')?.value ?? '').trim();

  if (!tipoFalla) {
    showToast('Selecciona un tipo de falla', 'alert-triangle');
    $('repEditTipoFalla')?.focus?.();
    return;
  }
  if (!olt) {
    showToast('Ingresa el equipo / HUB / OLT', 'alert-triangle');
    $('repEditOlt')?.focus?.();
    return;
  }
  if (!observacion) {
    showToast('La observación inicial no puede estar vacía', 'alert-triangle');
    $('repEditObservacion')?.focus?.();
    return;
  }

  const usuariosRaw = String($('repEditUsuarios')?.value ?? '').trim();
  const payload = {
    estado: String($('repEditEstado')?.value ?? 'INICIO').trim().toUpperCase(),
    analista: String($('repEditAnalista')?.value ?? '').trim(),
    tipoFalla,
    olt,
    tarjeta: String($('repEditTarjeta')?.value ?? '').trim(),
    pon: String($('repEditPon')?.value ?? '').trim(),
    cajaNap: String($('repEditCajaNap')?.value ?? '').trim(),
    coordenadasNap: String($('repEditCoordenadas')?.value ?? '').trim(),
    ticket: String($('repEditTicket')?.value ?? '').trim(),
    usuarios: usuariosRaw === '' ? null : usuariosRaw,
    tiempoAfectacion: String($('repEditTiempo')?.value ?? '').trim(),
    observacion,
  };

  const saveBtn = $('btnGuardarReporteEdit');
  isSaving = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    await updateRegistroEvent(store.apiBaseUrl, editingCorr, payload);
    closeReporteEditModal();
    showToast('Reporte actualizado', 'check-circle');
    await onReportesChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      closeReporteEditModal();
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al actualizar el reporte', 'alert-triangle');
  } finally {
    isSaving = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleDeleteReporte(corr, actorRole) {
  if (isDeleting) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para eliminar reportes', 'alert-triangle');
    return;
  }

  const cleanCorr = String(corr ?? '').trim();
  const item = getConsolidated().find((entry) => String(entry?.corr ?? '').trim() === cleanCorr);
  if (!item) return;

  const label = item.id || `#${cleanCorr}`;
  const confirmed = confirm(
    `¿Eliminar permanentemente el reporte ${label}?\n\nSe eliminarán todas sus filas del historial y cualquier remisión asociada.`
  );
  if (!confirmed) return;

  isDeleting = true;
  try {
    await deleteRegistroEvent(store.apiBaseUrl, cleanCorr);
    showToast('Reporte eliminado', 'check-circle');
    await onReportesChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al eliminar el reporte', 'alert-triangle');
  } finally {
    isDeleting = false;
  }
}

export function initReportesGestion({
  getRole = null,
  onReportesChanged = null,
  onUnauthorized = null,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onReportesChangedHandler = typeof onReportesChanged === 'function' ? onReportesChanged : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;

  bindOnce($('gList'), 'click', (event) => {
    const statusBtn = event.target?.closest?.('[data-rep-status]');
    if (statusBtn) {
      const nextStatus = statusBtn.dataset?.repStatus;
      if (nextStatus === 'all' || nextStatus === 'active' || nextStatus === 'finalizado') {
        statusFilter = nextStatus;
        if (isReportesTabActive()) {
          renderReportesGestion();
        }
      }
      return;
    }

    const editBtn = event.target?.closest?.('[data-rep-gestion-edit]');
    if (editBtn) {
      openReporteEditModal(editBtn.dataset.repGestionEdit);
      return;
    }

    const delBtn = event.target?.closest?.('[data-rep-gestion-delete]');
    if (delBtn) {
      return handleDeleteReporte(delBtn.dataset.repGestionDelete);
    }
  });

  bindOnce($('btnGuardarReporteEdit'), 'click', () => handleSaveReporteEdit());
  bindOnce($('btnCancelarReporteEdit'), 'click', closeReporteEditModal);
  bindOnce($('btnCloseRepEditModal'), 'click', closeReporteEditModal);

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('reporteEditModal')?.classList?.contains('show')) {
        closeReporteEditModal();
      }
    });
  }

  syncReportesGestionCountBadge();
}
