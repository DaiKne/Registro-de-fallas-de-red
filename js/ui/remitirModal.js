import { normalizeSearchText } from '../domain/olt.js';
import { createDerivacion, fetchDerivacionDestinos } from '../services/api.js';
import {
  addLocalRecord,
  getConsolidated,
  markOwnRecord,
  store,
} from '../state/store.js';
import { $, showToast } from './dom.js';

let destinosList = [];
let destinosPreloaded = false;
let activeCorr = null;
let isSubmitting = false;
let isLoadingDestinos = false;
let requestEpoch = 0;

let onRemittedFn = null;
let onConflictFn = null;
let getSessionFn = () => null;
let fetchDestinosFn = fetchDerivacionDestinos;
let createDerivacionFn = createDerivacion;

const boundElements = new WeakSet();
const boundDocs = new WeakSet();

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

function populateTecnicoSelect(selectedVal = '') {
  const selectEl = $('rmTecnico');
  if (!selectEl) return;

  const prev = selectedVal !== '' ? String(selectedVal) : String(selectEl.value || '');
  selectEl.innerHTML = '';

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '-- Seleccionar técnico / área --';
  selectEl.appendChild(placeholder);

  for (const item of destinosList) {
    if (!item || item.id === undefined || item.id === null) continue;
    const opt = document.createElement('option');
    opt.value = String(item.id);
    const nombre = String(item.nombre || '').trim();
    const area = String(item.area || '').trim();
    opt.textContent = area ? `${nombre} (${area})` : nombre;
    selectEl.appendChild(opt);
  }

  const valid = Array.from(selectEl.options).some((o) => o.value === prev);
  selectEl.value = valid ? prev : '';
}

function populateRemitidoPorSelect(preferredName = '') {
  const selectEl = $('rmRemitidoPor');
  if (!selectEl) return;

  selectEl.innerHTML = '';
  const analistas = Array.isArray(store.catalogs?.analistas)
    ? store.catalogs.analistas
    : [];
  const names = [];
  const seen = new Set();

  for (const item of analistas) {
    const raw = typeof item === 'string' ? item : item?.nombre;
    const clean = String(raw ?? '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    names.push(clean);
  }
  if (!seen.has('S/A')) {
    seen.add('S/A');
    names.push('S/A');
  }

  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    selectEl.appendChild(opt);
  }

  const target = String(preferredName ?? '').trim();
  if (target) {
    const exact = Array.from(selectEl.options).find((o) => o.value === target);
    if (exact) {
      selectEl.value = exact.value;
      return;
    }
    const normalizedTarget = normalizeSearchText(target);
    const fuzzy = normalizedTarget
      ? Array.from(selectEl.options).find(
          (o) => normalizeSearchText(o.value) === normalizedTarget
        )
      : null;
    if (fuzzy) {
      selectEl.value = fuzzy.value;
      return;
    }

    const customOpt = document.createElement('option');
    customOpt.value = target;
    customOpt.textContent = target;
    customOpt.dataset.dynamic = 'true';
    selectEl.appendChild(customOpt);
    selectEl.value = target;
    return;
  }

  selectEl.value = seen.has('S/A') ? 'S/A' : selectEl.options[0]?.value || '';
}

async function refreshDestinosFromApi() {
  if (isLoadingDestinos) return;
  const requestApiBase = store.apiBaseUrl;
  const epoch = requestEpoch;
  isLoadingDestinos = true;
  try {
    const data = await fetchDestinosFn(requestApiBase);
    if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
      return;
    }
    if (Array.isArray(data)) {
      destinosList = data;
      populateTecnicoSelect();
    }
  } catch {
    // Keep existing cached list if offline or request fails
  } finally {
    if (epoch === requestEpoch) {
      isLoadingDestinos = false;
    }
  }
}

/**
 * Preloads technician destination options for the Remitir modal (useful in tests or SSR hydration).
 */
export function setRemitirDestinos(destinos = []) {
  destinosList = Array.isArray(destinos) ? [...destinos] : [];
  destinosPreloaded = true;
  populateTecnicoSelect();
}

/**
 * Closes the Remitir modal and resets the active correlativo selection.
 */
export function closeRemitirModal() {
  activeCorr = null;
  $('remitirModal')?.classList.remove('show');
}

/**
 * Opens the Remitir modal for an active event correlativo and hydrates its selects.
 */
export function openRemitirModal(corr) {
  const record = getConsolidated().find((item) => item.corr === corr);
  if (!record) return false;

  if (record.estado === 'FINALIZACION') {
    showToast('Este evento ya está finalizado', 'alert-triangle');
    return false;
  }

  activeCorr = corr;

  const titleEl = $('rmEventTitle');
  const metaEl = $('rmEventMeta');
  if (titleEl) {
    titleEl.textContent = `Remitir ${record.id}`;
  }
  if (metaEl) {
    metaEl.textContent = `${record.id} · ${record.tipoFalla} en ${record.olt} · ${record.fecha} ${record.hora}`;
  }

  populateTecnicoSelect('');

  const session = getSessionFn?.();
  const preferredAnalyst =
    String(session?.nombre || '').trim() ||
    (record.analista && record.analista !== 'S/A' ? record.analista : '') ||
    'S/A';
  populateRemitidoPorSelect(preferredAnalyst);

  const obsEl = $('rmObs');
  if (obsEl) {
    obsEl.value = '';
  }

  $('remitirModal')?.classList.add('show');

  if (!destinosPreloaded) {
    void refreshDestinosFromApi();
  }

  return true;
}

async function handleSubmitRemitir() {
  if (isSubmitting) return;

  const base = getConsolidated().find((item) => item.corr === activeCorr);
  if (!base) return;

  const tecnicoId = String($('rmTecnico')?.value ?? '').trim();
  if (!tecnicoId) {
    showToast('Selecciona un técnico o área destino', 'alert-triangle');
    return;
  }

  const observacionDerivacion = String($('rmObs')?.value ?? '').trim();
  if (!observacionDerivacion) {
    showToast('Escribe una observación o instrucción para el técnico', 'alert-triangle');
    return;
  }

  const session = getSessionFn?.();
  const remitidoPor =
    String($('rmRemitidoPor')?.value ?? '').trim() ||
    String(session?.nombre || '').trim() ||
    'S/A';

  const requestApiBase = store.apiBaseUrl;
  const epoch = requestEpoch;
  const btn = $('btnConfirmRemitir');
  isSubmitting = true;
  if (btn) btn.disabled = true;

  try {
    let res;
    try {
      res = await createDerivacionFn(requestApiBase, {
        registroId: base.dbId,
        corr: base.corr,
        tecnicoUsuarioId: Number(tecnicoId),
        remitidoPor,
        observacionDerivacion,
      });
    } catch (err) {
      if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
        return;
      }
      if (err?.status === 409 || err?.code === 'EVENT_ALREADY_FINALIZED') {
        showToast(err?.message || 'Este evento ya está finalizado', 'alert-triangle');
        closeRemitirModal();
        onConflictFn?.(err);
        return;
      }
      showToast(err?.message || 'Error al remitir el evento', 'alert-triangle');
      return;
    }

    if (store.apiBaseUrl !== requestApiBase || epoch !== requestEpoch) {
      return;
    }

    if (res?.registroFinalizado) {
      markOwnRecord(res.registroFinalizado);
      addLocalRecord(res.registroFinalizado);
    }

    closeRemitirModal();
    showToast(`Evento ${base.id} remitido y finalizado`, 'check-circle');
    onRemittedFn?.(res);
  } finally {
    isSubmitting = false;
    if (btn) btn.disabled = false;
  }
}

/**
 * Resets cached destination list and active modal state.
 */
export function resetRemitirModalState() {
  requestEpoch += 1;
  destinosList = [];
  destinosPreloaded = false;
  activeCorr = null;
  isSubmitting = false;
  isLoadingDestinos = false;
  closeRemitirModal();
}

/**
 * Initializes the Remitir modal event bindings and callbacks.
 */
export function initRemitirModal({
  onRemitted = null,
  getSession = null,
  onConflict = null,
  createDerivacionImpl = createDerivacion,
  fetchDestinosImpl = fetchDerivacionDestinos,
} = {}) {
  requestEpoch += 1;
  destinosList = [];
  destinosPreloaded = false;
  activeCorr = null;
  isSubmitting = false;
  isLoadingDestinos = false;
  onRemittedFn = typeof onRemitted === 'function' ? onRemitted : null;
  onConflictFn = typeof onConflict === 'function' ? onConflict : null;
  getSessionFn = typeof getSession === 'function' ? getSession : () => null;
  createDerivacionFn =
    typeof createDerivacionImpl === 'function' ? createDerivacionImpl : createDerivacion;
  fetchDestinosFn =
    typeof fetchDestinosImpl === 'function' ? fetchDestinosImpl : fetchDerivacionDestinos;

  bindOnce($('btnConfirmRemitir'), 'click', () => handleSubmitRemitir());
  bindOnce($('btnCancelarRemitir'), 'click', closeRemitirModal);
  bindOnce($('btnCloseRemitirModal'), 'click', closeRemitirModal);

  if (typeof document !== 'undefined' && !boundDocs.has(document)) {
    boundDocs.add(document);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && $('remitirModal')?.classList.contains('show')) {
        closeRemitirModal();
      }
    });
  }
}
