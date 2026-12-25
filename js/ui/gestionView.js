import { AUTH_ROLES } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import { classifyEquipmentGroup, normalizeSearchText } from '../domain/olt.js';
import {
  createCatalogItem,
  deleteCatalogItem,
  updateCatalogItem,
} from '../services/api.js';
import { loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';
import {
  getNotificacionesGestionState,
  handleNotificacionesGestionSearch,
  loadNotificacionesGestion,
  loadNotificationTargetsGestion,
  renderNotificacionesGestion,
  syncNotificacionesGestionCountBadge,
} from './notificacionesGestion.js';
import {
  loadOrdenesSaeGestion,
  renderOrdenesSaeGestion,
  syncOrdenesSaeGestionCountBadge,
} from './ordenesSaeGestion.js';
import {
  loadRemitidosGestion,
  renderRemitidosGestion,
  syncRemitidosGestionCountBadge,
} from './remitidosGestion.js';
import {
  renderReportesGestion,
  syncReportesGestionCountBadge,
} from './reportesGestion.js';
import {
  hasDestroyedSystemResult,
  loadSistemaIntegrations,
  loadSistemaTeardownStatus,
  renderSistemaGestion,
} from './sistemaGestion.js';
import {
  loadUsuariosGestion,
  openUsuarioCreateModal,
  renderUsuariosGestion,
  syncUsuariosCountBadge,
} from './usuariosGestion.js';

const CATALOG_META = {
  analistas: {
    storeKey: 'analistas',
    field: 'nombre',
    title: 'Analistas',
    singular: 'analista',
    fieldLabel: 'Nombre',
    placeholder: 'Nombre del nuevo analista...',
    searchPlaceholder: 'Buscar analista...',
    maxLength: 100,
  },
  equipos: {
    storeKey: 'equipos',
    field: 'descripcion',
    title: 'Equipos (HUB / OLT)',
    singular: 'equipo',
    fieldLabel: 'Descripción',
    placeholder: 'Descripción del nuevo equipo HUB / OLT...',
    searchPlaceholder: 'Buscar equipo HUB / OLT...',
    maxLength: 150,
  },
  'tipos-falla': {
    storeKey: 'tiposFalla',
    field: 'descripcion',
    title: 'Tipos de fallas',
    singular: 'tipo de falla',
    fieldLabel: 'Descripción',
    placeholder: 'Descripción del nuevo tipo de falla...',
    searchPlaceholder: 'Buscar tipo de falla...',
    maxLength: 100,
  },
};

const SUPERADMIN_ONLY_TABS = new Set(['remitidos', 'ordenes-sae', 'reportes', 'sistema']);
const NO_ADD_TABS = new Set(['notificaciones', ...SUPERADMIN_ONLY_TABS]);
const TABS_WITH_OWN_REFRESH = new Set(['notificaciones', 'sistema']);
const VALID_TABS = new Set([
  ...Object.keys(CATALOG_META),
  'usuarios',
  'notificaciones',
  ...SUPERADMIN_ONLY_TABS,
]);

let activeTab = 'analistas';
let editingContext = null;
let onCatalogMutatedCallback = null;
let onEnsureCatalogsCallback = null;
let onRefreshReportesCallback = null;
let getRoleCallback = null;
let isCreating = false;
let isSavingEdit = false;
let isDeleting = false;

function resolveActorRole() {
  if (typeof getRoleCallback === 'function') {
    const role = String(getRoleCallback() || '').trim().toLowerCase();
    if (role) return role;
  }
  return String(loadSession()?.role || '').trim().toLowerCase();
}

function isSuperadminActor() {
  return resolveActorRole() === AUTH_ROLES.SUPERADMIN;
}

function getMeta(resource = activeTab) {
  return CATALOG_META[resource] || CATALOG_META.analistas;
}

function getCatalogItems(resource = activeTab) {
  const meta = getMeta(resource);
  const items = store.catalogs?.[meta.storeKey];
  return Array.isArray(items) ? items : [];
}

function syncTabCounts() {
  document.querySelectorAll('#gTabs [data-gcount]').forEach((el) => {
    const key = el.dataset.gcount;
    if (!key || !CATALOG_META[key]) return;
    el.textContent = String(getCatalogItems(key).length);
  });
  syncUsuariosCountBadge();
  syncNotificacionesGestionCountBadge();
  syncRemitidosGestionCountBadge();
  syncOrdenesSaeGestionCountBadge();
  syncReportesGestionCountBadge();
}

function syncTabButtons() {
  document.querySelectorAll('#gTabs [data-g-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gTab === activeTab);
  });
}

export function getActiveGestionTab() {
  return activeTab;
}

export function setActiveGestionTab(resource) {
  if (!VALID_TABS.has(resource)) return;
  if (SUPERADMIN_ONLY_TABS.has(resource) && !isSuperadminActor()) return;
  activeTab = resource;
}

export function renderGestionView() {
  if (
    SUPERADMIN_ONLY_TABS.has(activeTab) &&
    !isSuperadminActor() &&
    !(activeTab === 'sistema' && hasDestroyedSystemResult())
  ) {
    activeTab = 'analistas';
  }
  syncTabCounts();
  syncTabButtons();
  $('btnGestionAdd')?.classList?.toggle('is-hidden', NO_ADD_TABS.has(activeTab));
  $('btnGestionRefresh')?.classList?.toggle('is-hidden', TABS_WITH_OWN_REFRESH.has(activeTab));
  document.querySelector?.('.gestion-search-bar')?.classList?.toggle('is-hidden', activeTab === 'sistema');

  if (activeTab === 'usuarios') {
    renderUsuariosGestion();
    return;
  }

  if (activeTab === 'notificaciones') {
    renderNotificacionesGestion();
    return;
  }

  if (activeTab === 'remitidos') {
    renderRemitidosGestion();
    return;
  }

  if (activeTab === 'ordenes-sae') {
    renderOrdenesSaeGestion();
    return;
  }

  if (activeTab === 'reportes') {
    renderReportesGestion();
    return;
  }

  if (activeTab === 'sistema') {
    renderSistemaGestion();
    return;
  }

  const meta = getMeta(activeTab);
  const allItems = getCatalogItems(activeTab);

  const titleEl = $('gSectionTitle');
  if (titleEl) {
    titleEl.textContent = meta.title;
  }

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${allItems.length} ${allItems.length === 1 ? 'elemento registrado' : 'elementos registrados'}`;
  }

  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = meta.searchPlaceholder;
  }

  const listEl = $('gList');
  if (!listEl) return;

  const query = normalizeSearchText($('gSearch')?.value || '');
  const filtered = query
    ? allItems.filter((item) =>
        normalizeSearchText(item?.[meta.field] ?? '').includes(query)
      )
    : allItems;

  if (!filtered.length) {
    listEl.innerHTML = query
      ? '<div class="empty">No se encontraron elementos con esa búsqueda.</div>'
      : `<div class="empty">No hay ${escapeHtml(meta.title.toLowerCase())} registrados.</div>`;
    return;
  }

  const head = `<div class="gestion-head">
    <span>ID</span>
    <span>${escapeHtml(meta.fieldLabel)}</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = filtered
    .map((item) => {
      const id = Number(item?.id ?? 0);
      const label = String(item?.[meta.field] ?? '').trim();
      const safeId = escapeHtml(id);
      const safeLabel = escapeHtml(label);
      const groupBadge =
        activeTab === 'equipos'
          ? `<span class="gestion-group-badge">${escapeHtml(classifyEquipmentGroup(label))}</span>`
          : '';

      return `<div class="gestion-row" data-gestion-id="${safeId}">
        <div class="gestion-id">#${safeId}</div>
        <div class="gestion-main">
          <span class="gestion-label">${safeLabel}</span>
          ${groupBadge}
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-update" data-gestion-edit="${safeId}">
            ${renderIcon('edit', 'icon-xs')}Editar
          </button>
          <button type="button" class="btn-action btn-danger" data-gestion-delete="${safeId}">
            ${renderIcon('trash', 'icon-xs')}Eliminar
          </button>
        </div>
      </div>`;
    })
    .join('');

  const footer = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${allItems.length}</b></span></div>`;
  listEl.innerHTML = head + rowsHtml + footer;
}

export function closeGestionModal() {
  editingContext = null;
  $('gestionModal')?.classList.remove('show');
}

export function openGestionEditModal(resource, id) {
  const meta = CATALOG_META[resource];
  if (!meta) return false;

  const numericId = Number(id);
  const item = getCatalogItems(resource).find((entry) => Number(entry?.id) === numericId);
  if (!item) return false;

  const currentValue = String(item?.[meta.field] ?? '').trim();
  editingContext = { resource, id: numericId, originalValue: currentValue };

  const titleEl = $('gmTitle');
  if (titleEl) {
    titleEl.textContent = `Editar ${meta.singular}`;
  }
  const baseEl = $('gmBase');
  if (baseEl) {
    baseEl.textContent = `${meta.title} · ID #${numericId}`;
  }
  const labelEl = $('gmLabel');
  if (labelEl) {
    labelEl.textContent = meta.fieldLabel;
  }
  const valueEl = $('gmValue');
  if (valueEl) {
    valueEl.value = currentValue;
    valueEl.maxLength = meta.maxLength;
    valueEl.placeholder = meta.fieldLabel;
  }

  $('gestionModal')?.classList.add('show');
  if (typeof valueEl?.focus === 'function') {
    valueEl.focus();
  }
  return true;
}

function syncGestionNewForm(resource = activeTab) {
  const meta = getMeta(resource);
  const titleEl = $('gNewTitle');
  if (titleEl) {
    titleEl.textContent = `Agregar ${meta.singular}`;
  }
  const subtitleEl = $('gNewSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `Catálogo: ${meta.title}`;
  }
  const labelEl = $('gNewLabel');
  if (labelEl) {
    labelEl.textContent = meta.fieldLabel;
  }
  const valueEl = $('gNewValue');
  if (valueEl) {
    valueEl.placeholder = meta.placeholder;
    valueEl.maxLength = meta.maxLength;
  }
  const submitEl = $('gNewSubmitLabel');
  if (submitEl) {
    submitEl.textContent = `Guardar ${meta.singular}`;
  }
}

export function closeGestionAddModal() {
  $('gestionAddModal')?.classList.remove('show');
}

export function openGestionAddModal(resource = activeTab) {
  const targetResource = CATALOG_META[resource] ? resource : activeTab;
  const typeEl = $('gNewType');
  if (typeEl) {
    typeEl.value = targetResource;
  }
  const valueEl = $('gNewValue');
  if (valueEl) {
    valueEl.value = '';
  }
  syncGestionNewForm(targetResource);
  $('gestionAddModal')?.classList.add('show');
  if (typeof valueEl?.focus === 'function') {
    valueEl.focus();
  }
  return true;
}

async function notifyMutation(shouldResyncRows) {
  if (typeof onCatalogMutatedCallback === 'function') {
    await onCatalogMutatedCallback({ shouldResyncRows });
  } else {
    renderGestionView();
  }
}

async function handleAddItem() {
  if (isCreating) return;
  const typeVal = $('gNewType')?.value;
  const selectedResource = CATALOG_META[typeVal] ? typeVal : activeTab;
  const inputEl = $('gNewValue');
  const rawValue = String(inputEl?.value ?? '').trim();
  const meta = getMeta(selectedResource);

  if (!rawValue) {
    showToast(`Ingresa ${meta.field === 'nombre' ? 'un nombre' : 'una descripción'}`, 'alert-triangle');
    if (typeof inputEl?.focus === 'function') inputEl.focus();
    return;
  }

  const saveBtn = $('btnGestionSaveNew');
  isCreating = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    await createCatalogItem(store.apiBaseUrl, selectedResource, {
      [meta.field]: rawValue,
    });
    if (inputEl) inputEl.value = '';
    activeTab = selectedResource;
    closeGestionAddModal();
    showToast(`${meta.singular.charAt(0).toUpperCase() + meta.singular.slice(1)} agregado`, 'check-circle');
    await notifyMutation(false);
  } catch (err) {
    showToast(err?.message || `Error al agregar ${meta.singular}`, 'alert-triangle');
  } finally {
    isCreating = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleSaveEdit() {
  if (isSavingEdit || !editingContext) return;
  const { resource, id, originalValue } = editingContext;
  const meta = getMeta(resource);
  const valueEl = $('gmValue');
  const nextValue = String(valueEl?.value ?? '').trim();

  if (!nextValue) {
    showToast(`${meta.fieldLabel} no puede estar vacío`, 'alert-triangle');
    if (typeof valueEl?.focus === 'function') valueEl.focus();
    return;
  }

  if (nextValue === originalValue) {
    closeGestionModal();
    return;
  }

  const saveBtn = $('btnGuardarGestion');
  isSavingEdit = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    await updateCatalogItem(store.apiBaseUrl, resource, id, {
      [meta.field]: nextValue,
    });
    closeGestionModal();
    showToast(`${meta.singular.charAt(0).toUpperCase() + meta.singular.slice(1)} actualizado`, 'check-circle');
    await notifyMutation(true);
  } catch (err) {
    showToast(err?.message || `Error al actualizar ${meta.singular}`, 'alert-triangle');
  } finally {
    isSavingEdit = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleDeleteItem(resource, id) {
  if (isDeleting) return;
  const meta = getMeta(resource);
  const numericId = Number(id);
  const item = getCatalogItems(resource).find((entry) => Number(entry?.id) === numericId);
  if (!item) return;

  const label = String(item?.[meta.field] ?? '').trim();
  const confirmed = confirm(
    `¿Eliminar ${meta.singular} "${label}"?\n\nLos registros históricos que lo referencian se conservarán sin esta asignación.`
  );
  if (!confirmed) return;

  isDeleting = true;
  try {
    await deleteCatalogItem(store.apiBaseUrl, resource, numericId);
    showToast(`${meta.singular.charAt(0).toUpperCase() + meta.singular.slice(1)} eliminado`, 'check-circle');
    await notifyMutation(true);
  } catch (err) {
    showToast(err?.message || `Error al eliminar ${meta.singular}`, 'alert-triangle');
  } finally {
    isDeleting = false;
  }
}

export function loadActiveGestionTabData({ force = false } = {}) {
  if (CATALOG_META[activeTab]) {
    return onEnsureCatalogsCallback?.({ force });
  }
  if (activeTab === 'usuarios') {
    return loadUsuariosGestion({ force });
  }
  if (activeTab === 'notificaciones') {
    const subTab = getNotificacionesGestionState().subTab;
    if (subTab === 'targets' && isSuperadminActor()) {
      return loadNotificationTargetsGestion(undefined, { force });
    }
    return loadNotificacionesGestion({ resetPage: false, force });
  }
  if (activeTab === 'remitidos' && isSuperadminActor()) {
    return loadRemitidosGestion(undefined, { force });
  }
  if (activeTab === 'ordenes-sae' && isSuperadminActor()) {
    return loadOrdenesSaeGestion(undefined, { force });
  }
  if (activeTab === 'reportes' && isSuperadminActor()) {
    if (force) {
      return onRefreshReportesCallback?.();
    }
    syncReportesGestionCountBadge();
    return true;
  }
  if (activeTab === 'sistema' && isSuperadminActor()) {
    return Promise.all([
      loadSistemaIntegrations(undefined, { force }),
      loadSistemaTeardownStatus(undefined, { force }),
    ]);
  }
  return false;
}

export function initGestionView({
  onCatalogMutated,
  onEnsureCatalogs,
  onRefreshReportes,
  getRole,
} = {}) {
  activeTab = 'analistas';
  editingContext = null;
  onCatalogMutatedCallback = typeof onCatalogMutated === 'function' ? onCatalogMutated : null;
  onEnsureCatalogsCallback = typeof onEnsureCatalogs === 'function' ? onEnsureCatalogs : null;
  onRefreshReportesCallback = typeof onRefreshReportes === 'function' ? onRefreshReportes : null;
  getRoleCallback = typeof getRole === 'function' ? getRole : null;

  $('gTabs')?.addEventListener('click', (event) => {
    const btn = event.target?.closest?.('[data-g-tab]');
    if (!btn) return;
    const nextTab = btn.dataset?.gTab;
    if (!nextTab || !VALID_TABS.has(nextTab) || nextTab === activeTab) return;
    if (SUPERADMIN_ONLY_TABS.has(nextTab) && !isSuperadminActor()) return;
    activeTab = nextTab;
    const searchEl = $('gSearch');
    if (searchEl) searchEl.value = '';
    renderGestionView();
    void loadActiveGestionTabData({ force: false });
  });

  $('btnGestionRefresh')?.addEventListener('click', () => {
    void loadActiveGestionTabData({ force: true });
  });

  $('gSearch')?.addEventListener('input', () => {
    if (activeTab === 'notificaciones') {
      handleNotificacionesGestionSearch();
      return;
    }
    renderGestionView();
  });

  $('btnGestionAdd')?.addEventListener('click', () => {
    if (activeTab === 'usuarios') {
      openUsuarioCreateModal();
      return;
    }
    openGestionAddModal(activeTab);
  });

  $('gNewType')?.addEventListener('change', (event) => {
    const nextResource = event.target?.value;
    if (CATALOG_META[nextResource]) {
      syncGestionNewForm(nextResource);
    }
  });

  $('btnGestionSaveNew')?.addEventListener('click', () => handleAddItem());
  $('gNewValue')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      return handleAddItem();
    }
  });

  $('btnCloseGestionAddModal')?.addEventListener('click', closeGestionAddModal);
  $('btnGestionCancelNew')?.addEventListener('click', closeGestionAddModal);

  $('gList')?.addEventListener('click', (event) => {
    const editBtn = event.target?.closest?.('[data-gestion-edit]');
    if (editBtn) {
      openGestionEditModal(activeTab, editBtn.dataset.gestionEdit);
      return;
    }

    const deleteBtn = event.target?.closest?.('[data-gestion-delete]');
    if (deleteBtn) {
      return handleDeleteItem(activeTab, deleteBtn.dataset.gestionDelete);
    }
  });

  $('btnCloseGestionModal')?.addEventListener('click', closeGestionModal);
  $('btnCancelarGestion')?.addEventListener('click', closeGestionModal);
  $('btnGuardarGestion')?.addEventListener('click', () => handleSaveEdit());
  $('gmValue')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      return handleSaveEdit();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if ($('gestionAddModal')?.classList.contains('show')) {
      closeGestionAddModal();
    }
    if ($('gestionModal')?.classList.contains('show')) {
      closeGestionModal();
    }
  });

  renderGestionView();
}
