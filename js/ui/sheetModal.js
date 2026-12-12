import { normalizeSearchText } from '../domain/olt.js';
import {
  buildActionDate,
  calculateElapsedSinceStart,
  formatEventId,
  getDefaultObservation,
  getLocalDateKey,
  isActionBeforeStart,
  isDefaultObservation,
  normalizeTimeString,
} from '../domain/records.js';
import { createRegistro } from '../services/api.js';
import {
  addLocalRecord,
  getConsolidated,
  markOwnRecord,
  store,
} from '../state/store.js';
import { $, showToast } from './dom.js';
import { getActivePushEndpoint } from './pushNotifications.js';

function setAnalystSelectValue(selectEl, preferredName) {
  if (!selectEl) return;
  selectEl.querySelectorAll('option[data-dynamic="true"]').forEach((opt) => opt.remove());

  const clean = String(preferredName ?? '').trim();
  const options = Array.from(selectEl.options);
  const exact = options.find((opt) => opt.value === clean);
  if (exact) {
    selectEl.value = exact.value;
    return;
  }

  const normalizedTarget = normalizeSearchText(clean);
  if (normalizedTarget) {
    const fuzzy = options.find((opt) => normalizeSearchText(opt.value) === normalizedTarget);
    if (fuzzy) {
      selectEl.value = fuzzy.value;
      return;
    }

    const customOpt = document.createElement('option');
    customOpt.value = clean;
    customOpt.textContent = clean;
    customOpt.dataset.dynamic = 'true';
    selectEl.appendChild(customOpt);
    selectEl.value = clean;
    return;
  }

  const fallback = options.find((opt) => opt.value === 'S/A');
  selectEl.value = fallback ? fallback.value : options[0]?.value || '';
}

function updateSheetDurationPreview(base) {
  const tiempoEl = $('sTiempo');
  if (!tiempoEl || !base) return;
  const actionDate = buildActionDate($('sFecha')?.value, $('sHora')?.value, new Date());
  if (!actionDate || isActionBeforeStart(base.fecha, base.hora, actionDate)) {
    tiempoEl.value = '';
    return;
  }
  tiempoEl.value = calculateElapsedSinceStart(base.fecha, base.hora, actionDate);
}

function syncSheetDefaultObservation(tipoFalla, estado, { force = false } = {}) {
  const obsEl = $('sObs');
  if (!obsEl) return;

  const current = obsEl.value.trim();
  if (!force && current !== '' && !isDefaultObservation(current)) {
    return;
  }
  obsEl.value = getDefaultObservation(tipoFalla, estado);
}

export function closeSheet() {
  $('sheet').classList.remove('show');
}

export function openSheet(corr, initialEstado = 'ACTUALIZACION') {
  const record = getConsolidated().find((x) => x.corr === corr);
  if (!record) return;

  const now = new Date();
  const targetEstado = initialEstado === 'FINALIZACION' ? 'FINALIZACION' : 'ACTUALIZACION';
  const preferredAnalyst =
    record.analista && record.analista !== 'S/A'
      ? record.analista
      : $('nAna')?.value || record.analista || 'S/A';

  store.editCorr = corr;
  $('sTitle').textContent = `Actualizar ${record.id}`;
  $('sBase').textContent = `${record.tipoFalla} en ${record.olt} · ${record.estado} · inicio ${record.fecha} ${record.hora}`;
  $('sEstado').value = targetEstado;
  setAnalystSelectValue($('sAna'), preferredAnalyst);
  if ($('sFecha')) $('sFecha').value = getLocalDateKey(now);
  if ($('sHora')) {
    $('sHora').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }
  updateSheetDurationPreview(record);
  const initialObs = String(record.observacionInicial || record.observacion || '').trim();
  const prevUpdates = String(record.observacionActualizacion || '').trim();
  if ($('sPrevObs')) $('sPrevObs').textContent = initialObs;
  if ($('sPrevUpdates')) $('sPrevUpdates').textContent = prevUpdates;
  $('sPrevUpdatesWrap')?.classList.toggle('is-hidden', !prevUpdates);
  $('sHistoryBox')?.classList.toggle('is-hidden', !initialObs && !prevUpdates);
  syncSheetDefaultObservation(record.tipoFalla, targetEstado, { force: true });
  $('sAcc').value = '';
  $('sheet').classList.add('show');
}

function generateClientUid() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `noc-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
  );
}

let isSaving = false;

async function handleSaveSheet(onSaved, onConflict) {
  if (isSaving) return;

  if (!$('sObs').value.trim()) {
    showToast('Escribe una observación', 'alert-triangle');
    return;
  }

  const targetCorr = store.editCorr;
  const base = getConsolidated().find((x) => x.corr === targetCorr);
  if (!base) return;

  const est = $('sEstado').value;
  if (base.estado === 'FINALIZACION' && est === 'FINALIZACION') {
    showToast('Este evento ya está finalizado', 'alert-triangle');
    return;
  }

  const actionDate = buildActionDate($('sFecha')?.value, $('sHora')?.value, new Date());
  if (!actionDate) {
    showToast('Completa la fecha y hora de actualización', 'alert-triangle');
    return;
  }
  if (isActionBeforeStart(base.fecha, base.hora, actionDate)) {
    showToast('La fecha y hora de actualización no puede ser anterior al inicio del evento', 'alert-triangle');
    return;
  }

  if (est === 'FINALIZACION' && !confirm(`¿Cerrar definitivamente el evento ${base.id}?`)) {
    return;
  }

  const btn = $('btnGuardarCambio');
  isSaving = true;
  if (btn) btn.disabled = true;

  try {
    const letter = est === 'FINALIZACION' ? 'F' : 'A';
    const fechaAccion = $('sFecha')?.value || getLocalDateKey(actionDate);
    const horaAccion =
      normalizeTimeString($('sHora')?.value) ||
      `${String(actionDate.getHours()).padStart(2, '0')}:${String(actionDate.getMinutes()).padStart(2, '0')}`;
    const newObsText = $('sObs').value.trim();
    const initialObs = String(base.observacionInicial || base.observacion || '').trim();
    const fechaActualizacion = `${fechaAccion} ${horaAccion}:00`;
    const activePushEndpoint = getActivePushEndpoint();
    const payload = {
      id: formatEventId(est, targetCorr) || `EV-${letter}-${String(targetCorr).padStart(7, '0')}`,
      estado: est,
      analista: $('sAna')?.value || base.analista || 'S/A',
      fecha: base.fecha,
      hora: base.hora,
      fechaAccion,
      horaAccion,
      fechaActualizacion,
      tipoFalla: base.tipoFalla,
      olt: base.olt,
      tarjeta: base.tarjeta || '',
      pon: base.pon || '',
      cajaNap: base.cajaNap || '',
      coordenadasNap: base.coordenadasNap || '',
      usuarios: base.usuarios,
      ticket: base.ticket,
      tiempoAfectacion: calculateElapsedSinceStart(base.fecha, base.hora, actionDate),
      observacion: initialObs || newObsText,
      observacionActualizacion: newObsText,
      acciones: $('sAcc').value,
      clientUid: generateClientUid(),
      ...(activePushEndpoint ? { pushEndpoint: activePushEndpoint } : {}),
    };

    let res;
    try {
      res = await createRegistro(store.apiBaseUrl, payload);
    } catch (err) {
      if (err?.status === 409 || err?.code === 'EVENT_ALREADY_FINALIZED') {
        showToast(err?.message || 'Este evento ya está finalizado', 'alert-triangle');
        if (typeof onConflict === 'function') {
          onConflict(err);
        } else if (typeof onSaved === 'function') {
          onSaved(null);
        }
        return;
      }
      showToast(
        err?.message || 'Error al guardar actualización en MySQL',
        'alert-triangle'
      );
      return;
    }

    const serverRecord = res?.data;
    if (!serverRecord) {
      showToast('Respuesta inválida del servidor al guardar actualización en MySQL', 'alert-triangle');
      return;
    }

    markOwnRecord(serverRecord);
    const normalized = addLocalRecord(serverRecord);
    closeSheet();

    showToast(`${normalized.id} sincronizado`, 'check-circle');
    if (typeof onSaved === 'function') {
      onSaved({
        ...normalized,
        corr: targetCorr,
        ultimaObservacionActualizacion: newObsText,
      });
    }
  } finally {
    isSaving = false;
    if (btn) btn.disabled = false;
  }
}

export function initSheetModal({ onSaved, onConflict } = {}) {
  const sheet = $('sheet');
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) {
      closeSheet();
    }
  });

  $('btnCancelarSheet').addEventListener('click', closeSheet);
  $('btnGuardarCambio').addEventListener('click', () => handleSaveSheet(onSaved, onConflict));

  $('sEstado')?.addEventListener('change', () => {
    const base = getConsolidated().find((x) => x.corr === store.editCorr);
    if (base) {
      syncSheetDefaultObservation(base.tipoFalla, $('sEstado').value);
    }
  });

  ['sFecha', 'sHora'].forEach((id) => {
    $(id)?.addEventListener('change', () => {
      const base = getConsolidated().find((x) => x.corr === store.editCorr);
      if (base) {
        updateSheetDurationPreview(base);
      }
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sheet.classList.contains('show')) {
      closeSheet();
    }
  });
}
