import {
  escapeHtml,
  formatCierreReport,
  getCierreEventTimeInfo,
} from '../domain/formatters.js';
import { getCierreCandidateEvents, getStatusClass } from '../domain/records.js';
import { saveCierreJornada } from '../services/api.js';
import { getConsolidated, store } from '../state/store.js';
import { $, copyText, showToast } from './dom.js';

let currentCandidates = [];

function renderCierreItem(r, checked) {
  const statusClass = getStatusClass(r.estado);
  const ticketLabel = r.ticket ? ` · ${escapeHtml(r.ticket)}` : '';
  const { summaryLabel } = getCierreEventTimeInfo(r);
  const timeLabel = summaryLabel ? ` · <span class="ev-time">${escapeHtml(summaryLabel)}</span>` : '';
  return `<label class="ev-item"><input type="checkbox" value="${escapeHtml(r.corr)}" data-estado="${escapeHtml(r.estado)}"${checked ? ' checked' : ''}><span class="ev-item-body"><b>${escapeHtml(r.id)}</b> · <span class="ev-status ${statusClass}">${escapeHtml(r.estado)}</span> · ${escapeHtml(r.tipoFalla)} en ${escapeHtml(r.olt)}${ticketLabel}${timeLabel}</span></label>`;
}

function renderCierreEventList({ preserveSelection = false } = {}) {
  const previousSelection = new Map();
  if (preserveSelection) {
    document.querySelectorAll('#cList input[type="checkbox"]').forEach((el) => {
      previousSelection.set(el.value, el.checked);
    });
  }

  currentCandidates = getCierreCandidateEvents({
    rows: store.rows,
    consolidated: getConsolidated(),
    nowDate: new Date(),
  });

  if (!currentCandidates.length) {
    $('cList').innerHTML =
      '<div class="empty">No hay eventos activos ni con actividad registrada hoy.</div>';
    renderCierrePreview();
    return;
  }

  const active = currentCandidates.filter((r) => r.estado !== 'FINALIZACION');
  const finalized = currentCandidates.filter((r) => r.estado === 'FINALIZACION');

  const isChecked = (corr) =>
    preserveSelection && previousSelection.has(corr)
      ? previousSelection.get(corr)
      : true;

  const sections = [];
  if (active.length) {
    sections.push(
      `<div class="ev-group-label">Activos / pendientes (${active.length})</div>${active
        .map((r) => renderCierreItem(r, isChecked(r.corr)))
        .join('')}`
    );
  }
  if (finalized.length) {
    sections.push(
      `<div class="ev-group-label">Finalizados hoy (${finalized.length})</div>${finalized
        .map((r) => renderCierreItem(r, isChecked(r.corr)))
        .join('')}`
    );
  }

  $('cList').innerHTML = sections.join('');
  renderCierrePreview();
}

function getSelectedCierreEvents() {
  const selectedIds = new Set(
    Array.from(document.querySelectorAll('#cList input:checked')).map((el) => el.value)
  );
  const pool = currentCandidates.length ? currentCandidates : getConsolidated();
  return pool.filter((r) => selectedIds.has(r.corr));
}

export function renderCierrePreview() {
  const selectedEvents = getSelectedCierreEvents();

  $('cPrev').textContent = formatCierreReport({
    turno: $('cTurno').value,
    fecha: $('cFecha').value,
    hora: $('cHora').value,
    proveedor: $('cProv').value,
    antenas: $('cAnt').value,
    adicional: $('cAdd').value,
    eventos: selectedEvents,
  });
}

export function prepareCierre() {
  const now = new Date();
  $('cFecha').value = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  $('cHora').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  $('cAna').value = $('nAna').value || '';

  renderCierreEventList({ preserveSelection: false });
}

export function refreshCierreEvents() {
  renderCierreEventList({ preserveSelection: true });
}

function setCierreSelection(predicate) {
  document.querySelectorAll('#cList input[type="checkbox"]').forEach((el) => {
    el.checked = predicate(el);
  });
  renderCierrePreview();
}

export function initCierreView({ onSaved } = {}) {
  ['cTurno', 'cFecha', 'cHora', 'cAna', 'cProv', 'cAnt', 'cAdd'].forEach((id) => {
    const el = $(id);
    el.addEventListener('input', renderCierrePreview);
    el.addEventListener('change', renderCierrePreview);
  });

  $('cList').addEventListener('change', (event) => {
    if (event.target.matches('input[type="checkbox"]')) {
      renderCierrePreview();
    }
  });

  $('btnCierreAll').addEventListener('click', () => setCierreSelection(() => true));
  $('btnCierreActive').addEventListener('click', () =>
    setCierreSelection((el) => el.dataset.estado !== 'FINALIZACION')
  );
  $('btnCierreNone').addEventListener('click', () => setCierreSelection(() => false));

  let isSavingCierre = false;
  $('btnGuardarCierre').addEventListener('click', async () => {
    if (isSavingCierre) return;
    renderCierrePreview();

    const btn = $('btnGuardarCierre');
    isSavingCierre = true;
    if (btn) btn.disabled = true;

    try {
      const selectedEvents = getSelectedCierreEvents();
      const res = await saveCierreJornada(store.apiBaseUrl, {
        turno: $('cTurno').value,
        fecha: $('cFecha').value,
        hora: $('cHora').value,
        analista: $('cAna').value,
        proveedor: $('cProv').value,
        antenas: $('cAnt').value,
        adicional: $('cAdd').value,
        eventos: selectedEvents.map((r) => ({
          id: r.id,
          corr: r.corr,
          estado: r.estado,
          tipoFalla: r.tipoFalla,
          olt: r.olt,
          ticket: r.ticket,
          usuarios: r.usuarios,
          tiempoAfectacion: r.tiempoAfectacion,
        })),
        mensajeCompleto: $('cPrev').textContent,
      });

      const hasPersistedId =
        Boolean(res?.persisted) &&
        ((res?.id !== null && res?.id !== undefined && String(res.id).trim() !== '') ||
          (res?.data?.id !== null &&
            res?.data?.id !== undefined &&
            String(res.data.id).trim() !== ''));

      if (hasPersistedId) {
        const storage = String(res?.storage || '').toLowerCase();
        const isStructuredStore =
          storage === 'd1' || storage === 'd1+kv' || storage === 'kv-json' || storage === 'json';
        showToast(
          isStructuredStore
            ? 'Reporte de cierre guardado correctamente'
            : 'Reporte de cierre guardado en MySQL',
          'cloud-check'
        );
        if (typeof onSaved === 'function') {
          onSaved(res);
        }
      } else if (res?.code === 'MIGRATION_REQUIRED') {
        showToast(
          'Cierre listo para copiar. Ejecuta 001_enhancements.sql para guardarlo en MySQL.',
          'alert-triangle'
        );
      } else {
        showToast(
          res?.message || 'No se pudo confirmar el guardado del cierre',
          'alert-triangle'
        );
      }
    } catch (err) {
      showToast(
        err?.message || 'No se pudo guardar el cierre en MySQL',
        'alert-triangle'
      );
    } finally {
      isSavingCierre = false;
      if (btn) btn.disabled = false;
    }
  });

  $('btnCopiarCierre').addEventListener('click', () => {
    copyText($('cPrev').textContent);
  });
}
