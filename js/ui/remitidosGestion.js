import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../config.js';
import { escapeHtml, formatFriendlyDate } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import {
  deleteDerivacion,
  fetchDerivacionDestinos,
  fetchDerivaciones,
  updateDerivacion,
} from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

const ESTADO_META = Object.freeze({
  PENDIENTE: { label: 'Pendiente', cls: 'rem-pendiente' },
  EN_PROCESO: { label: 'Recibido', cls: 'rem-en-proceso' },
  RESUELTO: { label: 'Finalizado', cls: 'rem-resuelto' },
});

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

let remitidosList = [];
let destinosList = [];
let hasLoaded = false;
let lastLoadedAt = 0;
let lastLoadedApiBase = '';
let visibilityFilter = 'all';
let isLoading = false;
let loadError = '';
let isSaving = false;
let isDeleting = false;
const togglingIds = new Set();
let editingId = null;

let getRoleHandler = null;
let onRemitidosChangedHandler = null;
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

function isRemitidosTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'remitidos';
}

function getEstadoMeta(estado) {
  const key = String(estado || 'PENDIENTE').trim().toUpperCase();
  return ESTADO_META[key] || { label: key || 'Pendiente', cls: 'rem-pendiente' };
}

function isCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    hasLoaded &&
    !loadError &&
    lastLoadedApiBase === apiBase &&
    Date.now() - lastLoadedAt < ttlMs
  );
}

export function invalidateRemitidosGestionCache() {
  lastLoadedAt = 0;
}

export function syncRemitidosGestionCountBadge(actorRole) {
  const countText = isSuperadmin(actorRole)
    ? hasLoaded
      ? String(remitidosList.length)
      : '—'
    : '0';
  document.querySelectorAll?.('#gTabs [data-gcount]')?.forEach?.((el) => {
    if (el?.dataset?.gcount === 'remitidos') {
      el.textContent = countText;
    }
  });
}

export function setRemitidosGestionList(items, destinos = null) {
  remitidosList = Array.isArray(items) ? [...items] : [];
  if (Array.isArray(destinos)) {
    destinosList = [...destinos];
  }
  hasLoaded = true;
  lastLoadedAt = Date.now();
  lastLoadedApiBase = store.apiBaseUrl;
  loadError = '';
  syncRemitidosGestionCountBadge();
}

export function getRemitidosGestionList() {
  return [...remitidosList];
}

export function resetRemitidosGestionState() {
  remitidosList = [];
  destinosList = [];
  hasLoaded = false;
  lastLoadedAt = 0;
  lastLoadedApiBase = '';
  visibilityFilter = 'all';
  isLoading = false;
  loadError = '';
  isSaving = false;
  isDeleting = false;
  togglingIds.clear();
  editingId = null;
  closeRemitidoEditModal();
  syncRemitidosGestionCountBadge('');
}

function renderTecnicoOptions(item) {
  const selectEl = $('reTecnico');
  if (!selectEl) return;

  selectEl.innerHTML = '';
  const emptyOpt = document.createElement('option');
  emptyOpt.value = '';
  emptyOpt.textContent = '-- Sin técnico asignado --';
  selectEl.appendChild(emptyOpt);

  const seenIds = new Set();
  for (const tec of destinosList) {
    const id = Number(tec?.id ?? 0);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const opt = document.createElement('option');
    opt.value = String(id);
    const areaText = tec?.area ? ` · ${tec.area}` : '';
    opt.textContent = `${tec?.nombre || `Técnico #${id}`}${areaText}`;
    if (tec?.area) {
      opt.dataset.area = String(tec.area);
    }
    selectEl.appendChild(opt);
  }

  const currentTecId = Number(item?.tecnicoUsuarioId ?? 0);
  if (currentTecId > 0 && !seenIds.has(currentTecId)) {
    const fallbackOpt = document.createElement('option');
    fallbackOpt.value = String(currentTecId);
    const areaText = item?.areaDerivada ? ` · ${item.areaDerivada}` : '';
    fallbackOpt.textContent = `${item?.tecnicoNombre || `Técnico #${currentTecId}`}${areaText}`;
    if (item?.areaDerivada) {
      fallbackOpt.dataset.area = String(item.areaDerivada);
    }
    selectEl.appendChild(fallbackOpt);
  }

  selectEl.value = currentTecId > 0 ? String(currentTecId) : '';
}

export function closeRemitidoEditModal() {
  editingId = null;
  $('remitidoEditModal')?.classList?.remove('show');
}

export function openRemitidoEditModal(derivacionId, actorRole) {
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para editar remitidos', 'alert-triangle');
    return false;
  }

  const numericId = Number(derivacionId);
  const item = remitidosList.find((entry) => Number(entry?.id) === numericId);
  if (!item) return false;

  editingId = numericId;
  renderTecnicoOptions(item);

  const titleEl = $('remEditTitle');
  if (titleEl) {
    titleEl.textContent = `Editar remitido ${item.idEvento || `#${numericId}`}`;
  }
  const subtitleEl = $('remEditSubtitle');
  if (subtitleEl) {
    const subParts = [item.tipoFalla || '', item.olt || '', formatFriendlyDate(item.fechaDerivacion)]
      .filter(Boolean)
      .join(' · ');
    subtitleEl.textContent = subParts || `ID #${numericId}`;
  }

  const estadoEl = $('reEstado');
  if (estadoEl) {
    const est = String(item.estado || 'PENDIENTE').trim().toUpperCase();
    estadoEl.value = ESTADO_META[est] ? est : 'PENDIENTE';
  }
  const areaEl = $('reArea');
  if (areaEl) areaEl.value = String(item.areaDerivada || '');
  const remPorEl = $('reRemitidoPor');
  if (remPorEl) remPorEl.value = String(item.remitidoPor || '');
  const obsDerEl = $('reObsDerivacion');
  if (obsDerEl) obsDerEl.value = String(item.observacionDerivacion || '');
  const obsAreaEl = $('reObsArea');
  if (obsAreaEl) obsAreaEl.value = String(item.observacionArea || '');
  const ocultoEl = $('reOculto');
  if (ocultoEl) ocultoEl.checked = Boolean(item.oculto);

  $('remitidoEditModal')?.classList?.add('show');
  estadoEl?.focus?.();
  return true;
}

export function renderRemitidosGestion(actorRole) {
  const listEl = $('gList');
  if (!isSuperadmin(actorRole)) {
    syncRemitidosGestionCountBadge(actorRole);
    if (listEl) {
      listEl.innerHTML =
        '<div class="empty">No tienes permisos para gestionar los eventos remitidos.</div>';
    }
    return;
  }

  syncRemitidosGestionCountBadge(actorRole);

  const hiddenCount = remitidosList.filter((item) => Boolean(item?.oculto)).length;
  const visibleCount = remitidosList.length - hiddenCount;

  const titleEl = $('gSectionTitle');
  if (titleEl) titleEl.textContent = 'Remitidos';

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${visibleCount} visibles · ${hiddenCount} ocultos (${remitidosList.length} totales)`;
  }

  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = 'Buscar remitido por evento, falla, técnico, área o comentario...';
  }

  if (!listEl) return;

  if (isLoading && !remitidosList.length) {
    listEl.innerHTML = '<div class="empty">Cargando remitidos…</div>';
    return;
  }

  if (loadError && !remitidosList.length) {
    listEl.innerHTML = `<div class="empty">${escapeHtml(loadError)}</div>`;
    return;
  }

  const visChipsHtml = `<div class="gestion-rem-filter-bar" role="group" aria-label="Filtrar visibilidad de remitidos">
    <button type="button" class="btn-chip${visibilityFilter === 'all' ? ' active' : ''}" data-rem-vis="all">Todos (${remitidosList.length})</button>
    <button type="button" class="btn-chip${visibilityFilter === 'visible' ? ' active' : ''}" data-rem-vis="visible">Visibles (${visibleCount})</button>
    <button type="button" class="btn-chip${visibilityFilter === 'hidden' ? ' active' : ''}" data-rem-vis="hidden">Ocultos (${hiddenCount})</button>
  </div>`;

  const byVis = remitidosList.filter((item) => {
    const isHidden = Boolean(item?.oculto);
    if (visibilityFilter === 'visible') return !isHidden;
    if (visibilityFilter === 'hidden') return isHidden;
    return true;
  });

  const query = normalizeSearchText(searchInput?.value || '');
  const filtered = query
    ? byVis.filter((item) => {
        const haystack = normalizeSearchText(
          [
            item.idEvento,
            item.correlativo,
            item.tipoFalla,
            item.olt,
            item.tecnicoNombre,
            item.areaDerivada,
            item.remitidoPor,
            item.observacionDerivacion,
            item.observacionArea,
          ]
            .filter(Boolean)
            .join(' ')
        );
        return haystack.includes(query);
      })
    : byVis;

  if (!filtered.length) {
    const emptyMsg =
      remitidosList.length === 0
        ? 'No hay eventos remitidos registrados.'
        : 'No se encontraron remitidos con ese filtro.';
    listEl.innerHTML = `${visChipsHtml}<div class="empty">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  const head = `<div class="gestion-head">
    <span>Evento</span>
    <span>Remisión / Estado</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = filtered
    .map((item) => {
      const id = Number(item?.id ?? 0);
      const safeId = escapeHtml(id);
      const isHidden = Boolean(item?.oculto);
      const isToggling = togglingIds.has(id);
      const meta = getEstadoMeta(item?.estado);
      const eventLabel = item?.idEvento || `#${id}`;
      const techLine = [item?.tecnicoNombre || 'Sin técnico', item?.areaDerivada || '']
        .filter(Boolean)
        .join(' · ');
      const infoLine = [
        item?.olt ? `OLT: ${item.olt}` : '',
        techLine ? `Destino: ${techLine}` : '',
        item?.remitidoPor ? `Por: ${item.remitidoPor}` : '',
        item?.fechaDerivacion ? formatFriendlyDate(item.fechaDerivacion) : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const obsLine = [
        item?.observacionDerivacion ? `NOC: ${item.observacionDerivacion}` : '',
        item?.observacionArea ? `Op.: ${item.observacionArea}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const hiddenPill = isHidden
        ? `<span class="rem-hidden-pill">${renderIcon('eye-off', 'icon-xs')}Oculto</span>`
        : '';

      const hideBtnCls = isHidden ? 'btn-unhide' : 'btn-hide';
      const hideBtnIcon = isHidden ? 'eye' : 'eye-off';
      const hideBtnText = isToggling ? 'Guardando…' : isHidden ? 'Mostrar' : 'Ocultar';

      return `<div class="gestion-row gestion-rem-row${isHidden ? ' is-hidden-rem' : ''}" data-rem-gestion-id="${safeId}">
        <div class="gestion-id">${escapeHtml(eventLabel)}</div>
        <div class="gestion-rem-content">
          <div class="gestion-main">
            <span class="gestion-label">${escapeHtml(item?.tipoFalla || 'Incidencia remitida')}</span>
            <span class="status-pill ${escapeHtml(meta.cls)}"><span class="status-dot"></span><span>${escapeHtml(meta.label)}</span></span>
            ${hiddenPill}
          </div>
          ${infoLine ? `<div class="gestion-rem-sub">${escapeHtml(infoLine)}</div>` : ''}
          ${obsLine ? `<div class="gestion-rem-sub">${escapeHtml(obsLine)}</div>` : ''}
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-update" data-rem-gestion-edit="${safeId}">
            ${renderIcon('edit', 'icon-xs')}Editar
          </button>
          <button type="button" class="btn-action ${hideBtnCls}" data-rem-gestion-toggle-hidden="${safeId}"${isToggling ? ' disabled' : ''}>
            ${renderIcon(hideBtnIcon, 'icon-xs')}${hideBtnText}
          </button>
          <button type="button" class="btn-action btn-danger" data-rem-gestion-delete="${safeId}">
            ${renderIcon('trash', 'icon-xs')}Eliminar
          </button>
        </div>
      </div>`;
    })
    .join('');

  const footer = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${remitidosList.length}</b></span></div>`;
  listEl.innerHTML = visChipsHtml + head + rowsHtml + footer;
}

export async function loadRemitidosGestion(
  actorRole,
  { force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}
) {
  if (!isSuperadmin(actorRole)) {
    return { ok: false, error: 'FORBIDDEN' };
  }

  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoading || isCacheFresh(requestApiBase, ttlMs))) {
    return { ok: true, data: getRemitidosGestionList(), cached: true };
  }
  isLoading = true;
  loadError = '';
  if (isRemitidosTabActive() && !remitidosList.length) {
    renderRemitidosGestion(actorRole);
  }

  try {
    const [derivRes, destinosRes] = await Promise.all([
      fetchDerivaciones(requestApiBase, { includeHidden: true, limit: 1000 }),
      fetchDerivacionDestinos(requestApiBase).catch(() => destinosList),
    ]);
    if (store.apiBaseUrl !== requestApiBase) {
      return { ok: false, error: 'API base changed' };
    }
    setRemitidosGestionList(derivRes.data, Array.isArray(destinosRes) ? destinosRes : []);
    if (isRemitidosTabActive()) {
      renderRemitidosGestion(actorRole);
    }
    return { ok: true, data: getRemitidosGestionList() };
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return { ok: false, error: err?.message || 'Sesión expirada' };
    }
    loadError = err?.message || 'No se pudieron cargar los remitidos';
    if (isRemitidosTabActive()) {
      renderRemitidosGestion(actorRole);
    }
    return { ok: false, error: loadError };
  } finally {
    isLoading = false;
  }
}

async function handleSaveRemitidoEdit(actorRole) {
  if (isSaving || editingId === null) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para editar remitidos', 'alert-triangle');
    return;
  }

  const rawTec = String($('reTecnico')?.value ?? '').trim();
  const payload = {
    estado: String($('reEstado')?.value ?? '').trim() || 'PENDIENTE',
    areaDerivada: String($('reArea')?.value ?? '').trim(),
    remitidoPor: String($('reRemitidoPor')?.value ?? '').trim(),
    observacionDerivacion: String($('reObsDerivacion')?.value ?? '').trim(),
    observacionArea: String($('reObsArea')?.value ?? '').trim(),
    oculto: Boolean($('reOculto')?.checked),
  };
  if (rawTec !== '' && Number(rawTec) > 0) {
    payload.tecnicoUsuarioId = Number(rawTec);
  }

  const saveBtn = $('btnGuardarRemitidoEdit');
  isSaving = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    const res = await updateDerivacion(store.apiBaseUrl, editingId, payload);
    const updated = res?.data;
    if (updated) {
      const idx = remitidosList.findIndex((entry) => Number(entry?.id) === Number(editingId));
      if (idx >= 0) {
        remitidosList[idx] = updated;
      } else {
        remitidosList.unshift(updated);
      }
    }
    closeRemitidoEditModal();
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    syncRemitidosGestionCountBadge(actorRole);
    if (isRemitidosTabActive()) {
      renderRemitidosGestion(actorRole);
    }
    showToast('Remitido actualizado', 'check-circle');
    await onRemitidosChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      closeRemitidoEditModal();
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al actualizar el remitido', 'alert-triangle');
  } finally {
    isSaving = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleToggleHidden(derivacionId, actorRole) {
  const numericId = Number(derivacionId);
  if (!numericId || togglingIds.has(numericId)) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para ocultar o mostrar remitidos', 'alert-triangle');
    return;
  }

  const item = remitidosList.find((entry) => Number(entry?.id) === numericId);
  if (!item) return;

  const nextOculto = !Boolean(item.oculto);
  togglingIds.add(numericId);
  if (isRemitidosTabActive()) {
    renderRemitidosGestion(actorRole);
  }

  try {
    const res = await updateDerivacion(store.apiBaseUrl, numericId, { oculto: nextOculto });
    const updated = res?.data;
    if (updated) {
      const idx = remitidosList.findIndex((entry) => Number(entry?.id) === numericId);
      if (idx >= 0) {
        remitidosList[idx] = updated;
      }
    } else {
      item.oculto = nextOculto;
    }
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    showToast(nextOculto ? 'Remitido ocultado' : 'Remitido visible nuevamente', 'check-circle');
    await onRemitidosChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'No se pudo cambiar la visibilidad del remitido', 'alert-triangle');
  } finally {
    togglingIds.delete(numericId);
    if (isRemitidosTabActive()) {
      renderRemitidosGestion(actorRole);
    }
  }
}

async function handleDeleteRemitido(derivacionId, actorRole) {
  if (isDeleting) return;
  if (!isSuperadmin(actorRole)) {
    showToast('No tienes permisos para eliminar remitidos', 'alert-triangle');
    return;
  }

  const numericId = Number(derivacionId);
  const item = remitidosList.find((entry) => Number(entry?.id) === numericId);
  if (!item) return;

  const label = item.idEvento || `#${numericId}`;
  const confirmed = confirm(
    `¿Eliminar permanentemente el remitido ${label}?\n\nEl historial general del evento en NOC se conservará.`
  );
  if (!confirmed) return;

  isDeleting = true;
  try {
    await deleteDerivacion(store.apiBaseUrl, numericId);
    remitidosList = remitidosList.filter((entry) => Number(entry?.id) !== numericId);
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    syncRemitidosGestionCountBadge(actorRole);
    if (isRemitidosTabActive()) {
      renderRemitidosGestion(actorRole);
    }
    showToast('Remitido eliminado', 'check-circle');
    await onRemitidosChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al eliminar el remitido', 'alert-triangle');
  } finally {
    isDeleting = false;
  }
}

export function initRemitidosGestion({
  getRole = null,
  onRemitidosChanged = null,
  onUnauthorized = null,
} = {}) {
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onRemitidosChangedHandler = typeof onRemitidosChanged === 'function' ? onRemitidosChanged : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;

  bindOnce($('gList'), 'click', (event) => {
    const visBtn = event.target?.closest?.('[data-rem-vis]');
    if (visBtn) {
      const nextVis = visBtn.dataset?.remVis;
      if (nextVis === 'all' || nextVis === 'visible' || nextVis === 'hidden') {
        visibilityFilter = nextVis;
        renderRemitidosGestion();
      }
      return;
    }

    const editBtn = event.target?.closest?.('[data-rem-gestion-edit]');
    if (editBtn) {
      openRemitidoEditModal(editBtn.dataset.remGestionEdit);
      return;
    }

    const hideBtn = event.target?.closest?.('[data-rem-gestion-toggle-hidden]');
    if (hideBtn) {
      return handleToggleHidden(hideBtn.dataset.remGestionToggleHidden);
    }

    const delBtn = event.target?.closest?.('[data-rem-gestion-delete]');
    if (delBtn) {
      return handleDeleteRemitido(delBtn.dataset.remGestionDelete);
    }
  });

  bindOnce($('reTecnico'), 'change', (event) => {
    const selectEl = event?.target;
    const selectedOpt = selectEl?.selectedOptions?.[0] || selectEl?.options?.[selectEl?.selectedIndex];
    const tecArea = selectedOpt?.dataset?.area || '';
    const areaInput = $('reArea');
    if (areaInput && tecArea) {
      areaInput.value = tecArea;
    }
  });

  bindOnce($('btnGuardarRemitidoEdit'), 'click', () => handleSaveRemitidoEdit());
  bindOnce($('btnCancelarRemitidoEdit'), 'click', closeRemitidoEditModal);
  bindOnce($('btnCloseRemEditModal'), 'click', closeRemitidoEditModal);

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('remitidoEditModal')?.classList?.contains('show')) {
        closeRemitidoEditModal();
      }
    });
  }

  syncRemitidosGestionCountBadge();
}
