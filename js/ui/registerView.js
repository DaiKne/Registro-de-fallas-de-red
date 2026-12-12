import { normalizeSearchText } from '../domain/olt.js';
import {
  buildActionDate,
  calculateDuration,
  extractCorrelativo,
  formatEventId,
  getDefaultObservation,
  getLocalDateKey,
  isActionBeforeStart,
  isDefaultObservation,
  normalizeTimeString,
  validateExistingEventReference,
  validateRequiredEventFields,
} from '../domain/records.js';
import { createRegistro } from '../services/api.js';
import {
  addLocalRecord,
  getConsolidated,
  markOwnRecord,
  setApiBaseUrl,
  store,
} from '../state/store.js';
import { $, showToast } from './dom.js';
import { getSelectedOlts, resetMultiselect } from './multiselect.js';
import { getActivePushEndpoint } from './pushNotifications.js';

function extractUniqueCatalogLabels(items, prop) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const labels = [];
  items.forEach((item) => {
    const raw = typeof item === 'string' ? item : item?.[prop];
    const clean = String(raw ?? '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      labels.push(clean);
    }
  });
  return labels;
}

function populateSelectOptions(selectEl, labels, { placeholder = null } = {}) {
  if (!selectEl) return;

  const previousValue = String(selectEl.value ?? '').trim();
  selectEl.innerHTML = '';

  if (placeholder !== null) {
    const phOpt = document.createElement('option');
    phOpt.value = '';
    phOpt.textContent = placeholder;
    selectEl.appendChild(phOpt);
  }

  labels.forEach((label) => {
    const opt = document.createElement('option');
    opt.value = label;
    opt.textContent = label;
    selectEl.appendChild(opt);
  });

  if (previousValue !== '') {
    const exact = labels.find((label) => label === previousValue);
    if (exact) {
      selectEl.value = exact;
      return;
    }
    const targetNorm = normalizeSearchText(previousValue);
    const fuzzy = labels.find((label) => normalizeSearchText(label) === targetNorm);
    if (fuzzy) {
      selectEl.value = fuzzy;
      return;
    }
  }

  selectEl.value = placeholder !== null ? '' : (labels[0] || '');
}

/**
 * Populates #nAna, #sAna, and #cat selects from MySQL catalog data while preserving
 * the active user selection (including accent-normalized matches).
 */
export function populateCatalogSelects(catalogs = {}, { allowEmpty = false } = {}) {
  const rawAnalistas = extractUniqueCatalogLabels(catalogs?.analistas, 'nombre');
  if (rawAnalistas.length > 0 || allowEmpty) {
    const analistaOptions = [
      ...rawAnalistas.filter((name) => name.toUpperCase() !== 'S/A'),
      'S/A',
    ];
    populateSelectOptions($('nAna'), analistaOptions, {
      placeholder: '-- Seleccionar Analista --',
    });
    populateSelectOptions($('sAna'), analistaOptions, { placeholder: null });
  }

  const tiposFalla = extractUniqueCatalogLabels(catalogs?.tiposFalla, 'descripcion');
  if (tiposFalla.length > 0 || allowEmpty) {
    populateSelectOptions($('cat'), tiposFalla, {
      placeholder: '-- Seleccionar --',
    });
  }
}

function generateClientUid() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `noc-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
  );
}

export function fillDefaultDateTime() {
  const now = new Date();
  $('fecha').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  $('hora').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function updateDurationField() {
  $('tiempoAfectacion').value = calculateDuration(
    $('fecha').value,
    $('hora').value,
    $('horaAcc').value,
    $('fechaAcc')?.value || ''
  );
}

export function handleEstadoChange() {
  const est = $('estado').value;
  const isInicio = !est || est === 'INICIO';

  $('dAcc').classList.toggle('is-hidden', isInicio);
  $('dAcciones').classList.toggle('is-hidden', isInicio);

  const idInput = $('idEvento');
  idInput.readOnly = isInicio;

  if (isInicio) {
    idInput.value = '';
    idInput.placeholder = 'Se generará al guardar...';
    if ($('fechaAcc')) $('fechaAcc').value = '';
    $('horaAcc').value = '';
    $('tiempoAfectacion').value = '';
  } else {
    const now = new Date();
    idInput.value = '';
    idInput.placeholder = 'Ej: EV-I-0000001';
    if ($('fechaAcc')) $('fechaAcc').value = getLocalDateKey(now);
    $('horaAcc').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    updateDurationField();
  }
  clearFieldInvalidState(idInput);
  syncDefaultObservation();
}

function resolveEffectiveTipoFallaForDefaults() {
  const selected = $('cat')?.value || '';
  if (selected) return selected;

  const estado = $('estado')?.value || '';
  const rawId = $('idEvento')?.value?.trim() || '';
  if (!estado || estado === 'INICIO' || !rawId) {
    return '';
  }

  const refCheck = validateExistingEventReference({
    estado,
    rawId,
    consolidated: getConsolidated(),
  });
  return refCheck.mode === 'existing' ? (refCheck.base?.tipoFalla || '') : '';
}

function syncDefaultObservation() {
  const obsEl = $('obs');
  if (!obsEl) return;

  const current = obsEl.value.trim();
  if (current !== '' && !isDefaultObservation(current)) {
    return;
  }

  const nextDefault = getDefaultObservation(
    resolveEffectiveTipoFallaForDefaults(),
    $('estado')?.value || ''
  );
  obsEl.value = nextDefault;
  if (nextDefault) {
    clearFieldInvalidState(obsEl);
  }
}

const REQUIRED_FIELD_TARGETS = {
  estado: 'estado',
  fecha: 'fecha',
  hora: 'hora',
  tipoFalla: 'cat',
  olt: 'msTrigger',
  observacion: 'obs',
};

function clearFieldInvalidState(el) {
  if (!el) return;
  el.classList.remove('field-invalid');
  el.removeAttribute('aria-invalid');
}

function clearFieldErrors() {
  Object.values(REQUIRED_FIELD_TARGETS).forEach((id) => {
    clearFieldInvalidState($(id));
  });
  clearFieldInvalidState($('idEvento'));
}

function markInvalidFields(missing) {
  let firstEl = null;
  missing.forEach(({ field }) => {
    const el = $(REQUIRED_FIELD_TARGETS[field]);
    if (!el) return;
    el.classList.add('field-invalid');
    el.setAttribute('aria-invalid', 'true');
    if (!firstEl) firstEl = el;
  });

  if (firstEl) {
    if (typeof firstEl.scrollIntoView === 'function') {
      firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (typeof firstEl.focus === 'function') {
      firstEl.focus();
    }
  }
}

let isSubmitting = false;

export function closeRegisterModal() {
  $('msOlt')?.classList.remove('open');
  $('registerModal')?.classList.remove('show');
}

export function openRegisterModal() {
  const modal = $('registerModal');
  if (!modal) return;

  const cfgInput = $('cfgApiBase');
  if (cfgInput) {
    cfgInput.value = store.apiBaseUrl;
  }

  const isFreshForm =
    !String($('estado')?.value ?? '').trim() &&
    !String($('obs')?.value ?? '').trim() &&
    !String($('idEvento')?.value ?? '').trim();
  if (isFreshForm) {
    fillDefaultDateTime();
  }

  $('msOlt')?.classList.remove('open');
  clearFieldErrors();
  modal.classList.add('show');

  const box = modal.querySelector?.('.sbox');
  if (box) {
    box.scrollTop = 0;
  }

  const estadoEl = $('estado');
  if (typeof estadoEl?.focus === 'function') {
    estadoEl.focus();
  }
}

async function handleRegister(onEventRegistered) {
  if (isSubmitting) return;

  const est = $('estado').value;
  const olt = getSelectedOlts();
  const rawId = $('idEvento').value.trim();

  const refCheck = validateExistingEventReference({
    estado: est,
    rawId,
    consolidated: getConsolidated(),
  });
  if (!refCheck.valid) {
    clearFieldErrors();
    const idEl = $('idEvento');
    if (idEl) {
      idEl.classList.add('field-invalid');
      idEl.setAttribute('aria-invalid', 'true');
      if (typeof idEl.focus === 'function') idEl.focus();
    }
    showToast(refCheck.message, 'alert-triangle');
    return;
  }

  if (refCheck.mode === 'existing' && refCheck.base) {
    if (!$('fecha').value) $('fecha').value = refCheck.base.fecha;
    if (!$('hora').value) $('hora').value = refCheck.base.hora;
    if (!$('cat').value) $('cat').value = refCheck.base.tipoFalla;
  }

  const validation = validateRequiredEventFields({
    estado: est,
    fecha: $('fecha').value,
    hora: $('hora').value,
    tipoFalla: $('cat').value,
    olt,
    observacion: $('obs').value,
  });

  if (!validation.valid) {
    clearFieldErrors();
    markInvalidFields(validation.missing);
    showToast(validation.message, 'alert-triangle');
    return;
  }

  clearFieldErrors();

  if (
    refCheck.mode === 'existing' &&
    refCheck.base &&
    refCheck.base.olt &&
    olt !== refCheck.base.olt
  ) {
    const confirmed = confirm(
      `El ID ${refCheck.base.id} corresponde a "${refCheck.base.olt}" (${refCheck.base.tipoFalla || 'sin tipo'}). ¿Seguro que deseas actualizar ese evento en lugar de registrar uno nuevo?`
    );
    if (!confirmed) return;
  }

  let actionDate = null;
  if (est !== 'INICIO') {
    const startFecha = refCheck.base?.fecha || $('fecha').value;
    const startHora = refCheck.base?.hora || $('hora').value;
    const actionFechaVal = $('fechaAcc')?.value || getLocalDateKey();
    const actionHoraVal = $('horaAcc').value;
    if (actionHoraVal) {
      actionDate = buildActionDate(actionFechaVal, actionHoraVal, new Date());
      if (!actionDate) {
        showToast('Completa la fecha y hora de actualización', 'alert-triangle');
        return;
      }
      if (isActionBeforeStart(startFecha, startHora, actionDate)) {
        showToast('La fecha y hora de actualización no puede ser anterior al inicio del evento', 'alert-triangle');
        return;
      }
    }
  }

  const btn = $('btnRegistrar');
  isSubmitting = true;
  if (btn) btn.disabled = true;

  try {
    const base = refCheck.mode === 'existing' ? refCheck.base : null;
    const startFecha = base?.fecha || $('fecha').value;
    const startHora = base?.hora || $('hora').value;
    const tipoFalla = base?.tipoFalla || $('cat').value;
    const isFollowUp = est !== 'INICIO';
    const fechaAccion = isFollowUp ? ($('fechaAcc')?.value || getLocalDateKey()) : '';
    const horaAccion = isFollowUp ? normalizeTimeString($('horaAcc').value) : '';
    const tiempoAfectacion = isFollowUp
      ? (calculateDuration(startFecha, startHora, $('horaAcc').value, fechaAccion) ||
         $('tiempoAfectacion').value)
      : '';

    const isExistingFollowUp = refCheck.mode === 'existing' && Boolean(base);
    const newObsText = $('obs').value.trim();
    const initialObs = isExistingFollowUp
      ? String(base.observacionInicial || base.observacion || '').trim()
      : '';
    const fechaActualizacion =
      isExistingFollowUp && fechaAccion && horaAccion
        ? `${fechaAccion} ${horaAccion}:00`
        : '';

    const activePushEndpoint = getActivePushEndpoint();
    const payload = {
      id: refCheck.mode === 'existing' ? formatEventId(est, refCheck.corr) : '',
      estado: est,
      analista: $('nAna').value,
      fecha: startFecha,
      hora: startHora,
      fechaAccion,
      horaAccion,
      ...(fechaActualizacion ? { fechaActualizacion } : {}),
      tipoFalla,
      olt,
      tarjeta: base ? ($('tarjeta').value.trim() || base.tarjeta || '') : $('tarjeta').value,
      pon: base ? ($('pon').value.trim() || base.pon || '') : $('pon').value,
      cajaNap: base ? ($('cajaNap').value.trim() || base.cajaNap || '') : $('cajaNap').value,
      coordenadasNap: base ? ($('coord').value.trim() || base.coordenadasNap || '') : $('coord').value,
      usuarios: base && $('usu').value === '' ? (base.usuarios ?? '') : $('usu').value,
      ticket: base ? ($('ticket').value.trim() || base.ticket || '') : $('ticket').value,
      tiempoAfectacion,
      observacion: isExistingFollowUp ? (initialObs || newObsText) : $('obs').value,
      ...(isExistingFollowUp ? { observacionActualizacion: newObsText } : {}),
      acciones: isFollowUp ? $('acciones').value : '',
      clientUid: generateClientUid(),
      ...(activePushEndpoint ? { pushEndpoint: activePushEndpoint } : {}),
    };

    let res;
    try {
      res = await createRegistro(store.apiBaseUrl, payload);
    } catch (err) {
      showToast(err?.message || 'Error al registrar en MySQL', 'alert-triangle');
      return;
    }

    const serverRecord = res?.data;
    if (!serverRecord) {
      showToast('Respuesta inválida del servidor al registrar en MySQL', 'alert-triangle');
      return;
    }

    markOwnRecord(serverRecord);
    const normalized = addLocalRecord(serverRecord);

    $('estado').value = '';
    $('cat').value = '';
    $('tarjeta').value = '';
    $('pon').value = '';
    $('cajaNap').value = '';
    $('coord').value = '';
    $('usu').value = '';
    $('idEvento').value = '';
    $('obs').value = '';
    $('acciones').value = '';
    $('ticket').value = '';
    if ($('fechaAcc')) $('fechaAcc').value = '';
    $('horaAcc').value = '';
    $('tiempoAfectacion').value = '';
    fillDefaultDateTime();
    resetMultiselect();
    handleEstadoChange();
    closeRegisterModal();

    showToast(`${normalized.id} registrado`, 'check-circle');
    onEventRegistered({
      ...normalized,
      corr: refCheck.corr || extractCorrelativo(normalized.id),
      ...(isFollowUp ? { ultimaObservacionActualizacion: newObsText } : {}),
    });
  } finally {
    isSubmitting = false;
    if (btn) btn.disabled = false;
  }
}

export function initRegisterView({ onEventRegistered, onConfigSaved }) {
  const cfgInput = $('cfgApiBase');
  if (cfgInput) {
    cfgInput.value = store.apiBaseUrl;
  }

  $('estado').addEventListener('change', handleEstadoChange);
  $('cat')?.addEventListener('change', syncDefaultObservation);
  $('fechaAcc')?.addEventListener('change', updateDurationField);
  $('horaAcc').addEventListener('change', updateDurationField);
  $('fecha').addEventListener('change', updateDurationField);
  $('hora').addEventListener('change', updateDurationField);

  ['estado', 'fecha', 'hora', 'cat', 'obs'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    const eventName = el.tagName === 'SELECT' || el.type === 'date' || el.type === 'time' ? 'change' : 'input';
    el.addEventListener(eventName, () => {
      if (String(el.value ?? '').trim() !== '') {
        clearFieldInvalidState(el);
      }
    });
  });

  $('idEvento')?.addEventListener('input', () => {
    clearFieldInvalidState($('idEvento'));
    syncDefaultObservation();
  });

  $('msOpts')?.addEventListener('change', () => {
    if (getSelectedOlts()) {
      clearFieldInvalidState($('msTrigger'));
    }
  });

  $('btnRegistrar').addEventListener('click', () => handleRegister(onEventRegistered));
  $('btnCloseRegisterModal')?.addEventListener('click', closeRegisterModal);
  $('btnCancelRegisterModal')?.addEventListener('click', closeRegisterModal);

  const modal = $('registerModal');
  modal?.addEventListener('click', (event) => {
    if (event.target === modal) {
      closeRegisterModal();
    }
  });

  document.addEventListener('keydown', (event) => {
    const activeModal = $('registerModal');
    if (event.key !== 'Escape' || !activeModal?.classList.contains('show')) return;
    const ms = $('msOlt');
    if (ms?.classList.contains('open')) {
      ms.classList.remove('open');
      return;
    }
    closeRegisterModal();
  });

  $('btnGuardarCfg')?.addEventListener('click', () => {
    setApiBaseUrl($('cfgApiBase')?.value ?? '');
    if ($('cfgApiBase')) {
      $('cfgApiBase').value = store.apiBaseUrl;
    }
    showToast('Configuración de API guardada', 'check-circle');
    onConfigSaved();
  });
}
