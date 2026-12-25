import { AUTH_ROLES, GESTION_CACHE_TTL_MS } from '../config.js';
import { escapeHtml } from '../domain/formatters.js';
import { normalizeSearchText } from '../domain/olt.js';
import {
  createUsuario,
  deleteUsuario,
  fetchUsuarios,
  updateUsuario,
} from '../services/api.js';
import { getRoleLabel, loadSession } from '../services/auth.js';
import { store } from '../state/store.js';
import { $, showToast } from './dom.js';
import { renderIcon } from './icons.js';

const MIN_CLAVE_LENGTH = 4;

const BASE_ROLE_OPTIONS = Object.freeze([
  { value: AUTH_ROLES.ANALISTA, label: 'Analista' },
  { value: AUTH_ROLES.TECNICO, label: 'Técnico' },
  { value: AUTH_ROLES.ADMIN, label: 'Coordinador' },
]);

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

let usuariosList = [];
let hasLoaded = false;
let lastLoadedAt = 0;
let lastLoadedApiBase = '';
let isLoading = false;
let loadError = '';
let isSaving = false;
let isDeleting = false;
let editingUserId = null;
let modalActorRole = '';

let onUsersChangedHandler = null;
let getRoleHandler = null;
let onUnauthorizedHandler = null;

function isCacheFresh(apiBase, ttlMs = GESTION_CACHE_TTL_MS) {
  return (
    hasLoaded &&
    !loadError &&
    lastLoadedApiBase === apiBase &&
    Date.now() - lastLoadedAt < ttlMs
  );
}

export function invalidateUsuariosGestionCache() {
  lastLoadedAt = 0;
}

export function resetUsuariosGestionState() {
  usuariosList = [];
  hasLoaded = false;
  lastLoadedAt = 0;
  lastLoadedApiBase = '';
  isLoading = false;
  loadError = '';
  isSaving = false;
  isDeleting = false;
  closeUsuarioModal();
  syncUsuariosCountBadge();
}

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

function getVisibleUsuarios(actorRole) {
  const role = resolveActorRole(actorRole);
  if (role === AUTH_ROLES.SUPERADMIN) {
    return [...usuariosList];
  }
  return usuariosList.filter(
    (user) => String(user?.rol ?? '').trim().toLowerCase() !== AUTH_ROLES.SUPERADMIN
  );
}

export function getUsuariosCount(actorRole) {
  return getVisibleUsuarios(actorRole).length;
}

export function syncUsuariosCountBadge(actorRole) {
  const countText = hasLoaded ? String(getUsuariosCount(actorRole)) : '—';
  document.querySelectorAll?.('#gTabs [data-gcount]')?.forEach?.((el) => {
    if (el?.dataset?.gcount === 'usuarios') {
      el.textContent = countText;
    }
  });
}

function renderRoleOptions(actorRole) {
  const selectEl = $('uRol');
  if (!selectEl) return;

  const role = resolveActorRole(actorRole);
  const options =
    role === AUTH_ROLES.SUPERADMIN
      ? [...BASE_ROLE_OPTIONS, { value: AUTH_ROLES.SUPERADMIN, label: 'Control total' }]
      : [...BASE_ROLE_OPTIONS];

  selectEl.innerHTML = '';
  for (const item of options) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    selectEl.appendChild(opt);
  }
}

function setUserClaveVisibility(isVisible) {
  const input = $('uClave');
  const toggleBtn = $('btnToggleUserClave');
  if (input) {
    input.type = isVisible ? 'text' : 'password';
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-pressed', String(isVisible));
    toggleBtn.setAttribute('aria-label', isVisible ? 'Ocultar clave' : 'Mostrar clave');
    toggleBtn.innerHTML = renderIcon(isVisible ? 'eye-off' : 'eye', 'icon-sm');
  }
}

function setActivoField(isActivo) {
  const activoEl = $('uActivo');
  if (!activoEl) return;
  if (activoEl.tagName === 'SELECT') {
    activoEl.value = isActivo ? '1' : '0';
  } else {
    activoEl.checked = Boolean(isActivo);
  }
}

function readActivoField() {
  const activoEl = $('uActivo');
  if (!activoEl) return true;
  if (activoEl.tagName === 'SELECT') {
    return String(activoEl.value) !== '0';
  }
  return Boolean(activoEl.checked);
}

function isUsuariosTabActive() {
  const activeBtn = document.querySelector?.('#gTabs [data-g-tab].active');
  return activeBtn?.dataset?.gTab === 'usuarios';
}

export function setUsuariosList(users) {
  usuariosList = Array.isArray(users) ? [...users] : [];
  hasLoaded = true;
  lastLoadedAt = Date.now();
  lastLoadedApiBase = store.apiBaseUrl;
  loadError = '';
  syncUsuariosCountBadge();
}

export function getUsuariosList() {
  return [...usuariosList];
}

export function closeUsuarioModal() {
  editingUserId = null;
  modalActorRole = '';
  $('userModal')?.classList?.remove('show');
  setUserClaveVisibility(false);
}

export function openUsuarioCreateModal(actorRole) {
  const resolvedRole = resolveActorRole(actorRole);
  editingUserId = null;
  modalActorRole = resolvedRole;

  renderRoleOptions(resolvedRole);

  const titleEl = $('userModalTitle');
  if (titleEl) titleEl.textContent = 'Nuevo usuario';

  const subtitleEl = $('userModalSubtitle');
  if (subtitleEl) subtitleEl.textContent = 'Asigna rol, área y clave de acceso';

  const nombreEl = $('uNombre');
  if (nombreEl) nombreEl.value = '';

  const rolEl = $('uRol');
  if (rolEl) rolEl.value = AUTH_ROLES.ANALISTA;

  const areaEl = $('uArea');
  if (areaEl) areaEl.value = '';

  const claveEl = $('uClave');
  if (claveEl) {
    claveEl.value = '';
    claveEl.placeholder = 'Mínimo 4 caracteres';
  }

  const hintEl = $('uClaveHint');
  if (hintEl) {
    hintEl.textContent = 'Obligatoria al crear (mínimo 4 caracteres).';
  }

  setUserClaveVisibility(false);
  setActivoField(true);

  $('userModal')?.classList?.add('show');
  if (typeof nombreEl?.focus === 'function') {
    nombreEl.focus();
  }
  return true;
}

export function openUsuarioEditModal(userId, actorRole) {
  const resolvedRole = resolveActorRole(actorRole);
  const numericId = Number(userId);
  const user = usuariosList.find((entry) => Number(entry?.id) === numericId);
  if (!user) return false;

  const targetRol = String(user.rol ?? '').trim().toLowerCase();
  if (resolvedRole !== AUTH_ROLES.SUPERADMIN && targetRol === AUTH_ROLES.SUPERADMIN) {
    showToast('No tienes permisos para modificar este usuario', 'alert-triangle');
    return false;
  }

  editingUserId = numericId;
  modalActorRole = resolvedRole;

  renderRoleOptions(resolvedRole);

  const titleEl = $('userModalTitle');
  if (titleEl) titleEl.textContent = 'Editar usuario';

  const subtitleEl = $('userModalSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `Usuario #${numericId} · ${getRoleLabel(targetRol) || targetRol}`;
  }

  const nombreEl = $('uNombre');
  if (nombreEl) nombreEl.value = String(user.nombre ?? '');

  const rolEl = $('uRol');
  if (rolEl) rolEl.value = targetRol || AUTH_ROLES.ANALISTA;

  const areaEl = $('uArea');
  if (areaEl) areaEl.value = user.area ? String(user.area) : '';

  const claveEl = $('uClave');
  if (claveEl) {
    claveEl.value = '';
    claveEl.placeholder = 'Dejar en blanco para conservar';
  }

  const hintEl = $('uClaveHint');
  if (hintEl) {
    hintEl.textContent =
      'Déjala en blanco para conservar la clave actual, o escribe una nueva (mín. 4 caracteres) para rotarla.';
  }

  setUserClaveVisibility(false);
  setActivoField(Boolean(user.activo));

  $('userModal')?.classList?.add('show');
  if (typeof nombreEl?.focus === 'function') {
    nombreEl.focus();
  }
  return true;
}

export function renderUsuariosGestion(actorRole) {
  const resolvedRole = resolveActorRole(actorRole);
  const visibleUsers = getVisibleUsuarios(resolvedRole);
  syncUsuariosCountBadge(resolvedRole);

  const titleEl = $('gSectionTitle');
  if (titleEl) titleEl.textContent = 'Usuarios';

  const subtitleEl = $('gSectionSubtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `${visibleUsers.length} ${visibleUsers.length === 1 ? 'usuario registrado' : 'usuarios registrados'}`;
  }

  const searchInput = $('gSearch');
  if (searchInput) {
    searchInput.placeholder = 'Buscar usuario por nombre, rol o área...';
  }

  const listEl = $('gList');
  if (!listEl) return;

  if (isLoading && !visibleUsers.length) {
    listEl.innerHTML = '<div class="empty">Cargando usuarios…</div>';
    return;
  }

  if (loadError && !visibleUsers.length) {
    listEl.innerHTML = `<div class="empty">${escapeHtml(loadError)}</div>`;
    return;
  }

  const query = normalizeSearchText(searchInput?.value || '');
  const filtered = query
    ? visibleUsers.filter((user) => {
        const rol = String(user?.rol ?? '').trim().toLowerCase();
        const haystack = normalizeSearchText(
          `${user?.nombre || ''} ${rol} ${getRoleLabel(rol)} ${user?.area || ''}`
        );
        return haystack.includes(query);
      })
    : visibleUsers;

  if (!filtered.length) {
    listEl.innerHTML = query
      ? '<div class="empty">No se encontraron usuarios con esa búsqueda.</div>'
      : '<div class="empty">No hay usuarios registrados.</div>';
    return;
  }

  const head = `<div class="gestion-head">
    <span>ID</span>
    <span>Usuario</span>
    <span>Acciones</span>
  </div>`;

  const rowsHtml = filtered
    .map((user) => {
      const id = Number(user?.id ?? 0);
      const safeId = escapeHtml(id);
      const nombre = String(user?.nombre ?? '').trim();
      const rol = String(user?.rol ?? '').trim().toLowerCase();
      const roleLabel = getRoleLabel(rol) || rol;
      const area = user?.area ? String(user.area).trim() : '';
      const isActivo = Boolean(user?.activo);

      const areaBadge = area
        ? `<span class="gestion-group-badge">${escapeHtml(area)}</span>`
        : '';

      return `<div class="gestion-row" data-user-id="${safeId}">
        <div class="gestion-id">#${safeId}</div>
        <div class="gestion-main">
          <span class="gestion-label">${escapeHtml(nombre)}</span>
          <span class="usuario-role-pill" data-role="${escapeHtml(rol)}">${escapeHtml(roleLabel)}</span>
          ${areaBadge}
          <span class="usuario-status-pill ${isActivo ? 'is-active' : 'is-inactive'}">${isActivo ? 'Activo' : 'Inactivo'}</span>
        </div>
        <div class="row-actions">
          <button type="button" class="btn-action btn-update" data-user-edit="${safeId}">
            ${renderIcon('edit', 'icon-xs')}Editar / Clave
          </button>
          <button type="button" class="btn-action btn-danger" data-user-delete="${safeId}">
            ${renderIcon('trash', 'icon-xs')}Eliminar
          </button>
        </div>
      </div>`;
    })
    .join('');

  const footer = `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${visibleUsers.length}</b></span></div>`;
  listEl.innerHTML = head + rowsHtml + footer;
}

export async function loadUsuariosGestion({ force = true, ttlMs = GESTION_CACHE_TTL_MS } = {}) {
  const requestApiBase = store.apiBaseUrl;
  if (!force && (isLoading || isCacheFresh(requestApiBase, ttlMs))) {
    return { ok: true, data: getUsuariosList(), cached: true };
  }
  isLoading = true;
  loadError = '';
  if (isUsuariosTabActive() && !usuariosList.length) {
    renderUsuariosGestion();
  }

  try {
    const res = await fetchUsuarios(requestApiBase);
    if (store.apiBaseUrl !== requestApiBase) {
      return { ok: false, error: 'API base changed' };
    }
    setUsuariosList(res.data);
    if (isUsuariosTabActive()) {
      renderUsuariosGestion();
    }
    return { ok: true, data: getUsuariosList() };
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return { ok: false, error: err?.message || 'Sesión expirada' };
    }
    loadError = err?.message || 'No se pudieron cargar los usuarios';
    if (isUsuariosTabActive()) {
      renderUsuariosGestion();
    }
    return { ok: false, error: loadError };
  } finally {
    isLoading = false;
  }
}

async function handleSaveUsuario() {
  if (isSaving) return;

  const nombreEl = $('uNombre');
  const rolEl = $('uRol');
  const areaEl = $('uArea');
  const claveEl = $('uClave');

  const nombre = String(nombreEl?.value ?? '').trim();
  const rol = String(rolEl?.value ?? '').trim().toLowerCase();
  const area = String(areaEl?.value ?? '').trim();
  const clave = String(claveEl?.value ?? '').trim();
  const activo = readActivoField();
  const actorRole = modalActorRole || resolveActorRole();

  if (!nombre) {
    showToast('Ingresa el nombre del usuario', 'alert-triangle');
    nombreEl?.focus?.();
    return;
  }

  if (!rol || (actorRole !== AUTH_ROLES.SUPERADMIN && rol === AUTH_ROLES.SUPERADMIN)) {
    showToast('Selecciona un rol válido', 'alert-triangle');
    return;
  }

  const isEdit = editingUserId !== null;
  if (!isEdit && clave.length < MIN_CLAVE_LENGTH) {
    showToast(`La clave debe tener al menos ${MIN_CLAVE_LENGTH} caracteres`, 'alert-triangle');
    claveEl?.focus?.();
    return;
  }

  if (isEdit && clave !== '' && clave.length < MIN_CLAVE_LENGTH) {
    showToast(`La nueva clave debe tener al menos ${MIN_CLAVE_LENGTH} caracteres`, 'alert-triangle');
    claveEl?.focus?.();
    return;
  }

  const payload = {
    nombre,
    rol,
    area: area || null,
    activo,
  };
  if (!isEdit || clave !== '') {
    payload.clave = clave;
  }

  const saveBtn = $('btnGuardarUsuario');
  isSaving = true;
  if (saveBtn) saveBtn.disabled = true;

  try {
    if (isEdit) {
      const res = await updateUsuario(store.apiBaseUrl, editingUserId, payload);
      const updated = res?.data;
      if (updated) {
        const idx = usuariosList.findIndex((u) => Number(u?.id) === Number(editingUserId));
        if (idx >= 0) {
          usuariosList[idx] = updated;
        } else {
          usuariosList.push(updated);
        }
      }
      closeUsuarioModal();
      showToast(clave ? 'Usuario y clave actualizados' : 'Usuario actualizado', 'check-circle');
    } else {
      const res = await createUsuario(store.apiBaseUrl, payload);
      if (res?.data) {
        usuariosList.push(res.data);
      }
      closeUsuarioModal();
      showToast('Usuario creado', 'check-circle');
    }

    hasLoaded = true;
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    syncUsuariosCountBadge(actorRole);
    if (isUsuariosTabActive()) {
      renderUsuariosGestion(actorRole);
    }
    await onUsersChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      closeUsuarioModal();
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al guardar usuario', 'alert-triangle');
  } finally {
    isSaving = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleDeleteUsuario(userId, actorRole) {
  if (isDeleting) return;
  const resolvedRole = resolveActorRole(actorRole);
  const numericId = Number(userId);
  const user = usuariosList.find((entry) => Number(entry?.id) === numericId);
  if (!user) return;

  const targetRol = String(user.rol ?? '').trim().toLowerCase();
  if (resolvedRole !== AUTH_ROLES.SUPERADMIN && targetRol === AUTH_ROLES.SUPERADMIN) {
    showToast('No tienes permisos para eliminar este usuario', 'alert-triangle');
    return;
  }

  const label = String(user.nombre ?? '').trim();
  const roleLabel = getRoleLabel(targetRol) || targetRol;
  const confirmed = confirm(
    `¿Eliminar al usuario "${label}" (${roleLabel})?\n\nSu sesión activa quedará revocada de inmediato.`
  );
  if (!confirmed) return;

  isDeleting = true;
  try {
    await deleteUsuario(store.apiBaseUrl, numericId);
    usuariosList = usuariosList.filter((entry) => Number(entry?.id) !== numericId);
    hasLoaded = true;
    lastLoadedAt = Date.now();
    lastLoadedApiBase = store.apiBaseUrl;
    syncUsuariosCountBadge(resolvedRole);
    if (isUsuariosTabActive()) {
      renderUsuariosGestion(resolvedRole);
    }
    showToast('Usuario eliminado', 'check-circle');
    await onUsersChangedHandler?.();
  } catch (err) {
    if (err?.status === 401) {
      onUnauthorizedHandler?.(err);
      return;
    }
    showToast(err?.message || 'Error al eliminar usuario', 'alert-triangle');
  } finally {
    isDeleting = false;
  }
}

export function initUsuariosGestion({
  onUsersChanged = null,
  getRole = null,
  onUnauthorized = null,
} = {}) {
  onUsersChangedHandler = typeof onUsersChanged === 'function' ? onUsersChanged : null;
  getRoleHandler = typeof getRole === 'function' ? getRole : null;
  onUnauthorizedHandler = typeof onUnauthorized === 'function' ? onUnauthorized : null;

  bindOnce($('gList'), 'click', (event) => {
    const editBtn = event.target?.closest?.('[data-user-edit]');
    if (editBtn) {
      openUsuarioEditModal(editBtn.dataset.userEdit);
      return;
    }
    const delBtn = event.target?.closest?.('[data-user-delete]');
    if (delBtn) {
      return handleDeleteUsuario(delBtn.dataset.userDelete);
    }
  });

  bindOnce($('btnToggleUserClave'), 'click', () => {
    const input = $('uClave');
    const nextVisible = input?.type !== 'text';
    setUserClaveVisibility(nextVisible);
    input?.focus?.();
  });

  bindOnce($('btnGuardarUsuario'), 'click', () => handleSaveUsuario());
  bindOnce($('btnCancelarUsuario'), 'click', closeUsuarioModal);
  bindOnce($('btnCloseUserModal'), 'click', closeUsuarioModal);

  bindOnce($('uClave'), 'keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      return handleSaveUsuario();
    }
  });

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('userModal')?.classList?.contains('show')) {
        closeUsuarioModal();
      }
    });
  }

  syncUsuariosCountBadge();
}
