import { AUTH_ROLES } from '../config.js';
import {
  XLSX_MIME_TYPE,
  buildCierresCsv,
  buildCierresExportFilename,
  buildCierresJson,
  buildCierresXlsx,
  buildCsv,
  buildExportFilename,
  buildJson,
  buildNotificacionesExportFilename,
  buildNotificacionesJson,
  buildNotificacionesXlsx,
  buildOrdenesSaeCsv,
  buildOrdenesSaeExportFilename,
  buildOrdenesSaeJson,
  buildOrdenesSaeXlsx,
  buildReportesXlsx,
  filterExportRecords,
} from '../domain/export.js';
import {
  formatMonthLabel,
  getAvailableMonths,
  getLocalMonthKey,
} from '../domain/records.js';
import { fetchCierres, fetchNotificaciones, fetchOrdenesSae } from '../services/api.js';
import { getConsolidated, store } from '../state/store.js';
import { $, showToast, syncMonthSelectOptions, triggerDownload } from './dom.js';

let isExportingCierres = false;
let cachedCierres = [];
let hasLoadedCierres = false;
let migrationRequiredCierres = false;

let isExportingOrdenesSae = false;
let cachedOrdenesSae = [];
let hasLoadedOrdenesSae = false;

let isExportingNotificaciones = false;
let cachedNotificaciones = [];
let hasLoadedNotificaciones = false;

export function resetExportCierresCache() {
  cachedCierres = [];
  hasLoadedCierres = false;
  migrationRequiredCierres = false;
  cachedOrdenesSae = [];
  hasLoadedOrdenesSae = false;
  cachedNotificaciones = [];
  hasLoadedNotificaciones = false;
}

function resolveCierreFechaIso(item) {
  const iso = String(item?.fechaIso || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return iso;
  }

  const rawFecha = String(item?.fecha || '').trim();
  const dmy = rawFecha.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const ymd = rawFecha.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }

  const created = String(item?.createdAt || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(created) ? created : '';
}

function syncExportMonthOptions() {
  const monthEl = $('eMonth');
  if (!monthEl) return '';
  const months = getAvailableMonths(store.rows, { includeCurrentMonth: true });
  return syncMonthSelectOptions(monthEl, months, {
    selectedValue: monthEl.value || '',
    allLabel: 'Todos los meses',
    allPosition: 'first',
    currentMonth: getLocalMonthKey(),
  });
}

function getCurrentSelection() {
  const scope = $('eScope').value;
  const status = $('eStatus').value;
  const month = syncExportMonthOptions();
  const records = filterExportRecords({
    rows: store.rows,
    consolidated: getConsolidated(),
    scope,
    status,
    month,
  });
  return { scope, status, month, records };
}

function exportDataset(format) {
  const { scope, status, month, records } = getCurrentSelection();
  if (!records.length) {
    showToast('No hay registros para exportar', 'alert-triangle');
    return;
  }

  if (format === 'xlsx') {
    const xlsxBytes = buildReportesXlsx(records, { scope, status, month });
    triggerDownload(
      xlsxBytes,
      buildExportFilename(scope, 'xlsx', new Date(), month),
      XLSX_MIME_TYPE
    );
    showToast(`Exportados ${records.length} registro(s) en Excel (.xlsx)`, 'download');
    return;
  }

  if (format === 'csv') {
    const csv = buildCsv(records);
    triggerDownload(
      csv,
      buildExportFilename(scope, 'csv', new Date(), month),
      'text/csv;charset=utf-8;'
    );
    showToast(`Exportados ${records.length} registro(s) en CSV`, 'download');
    return;
  }

  const json = buildJson(records);
  triggerDownload(
    json,
    buildExportFilename(scope, 'json', new Date(), month),
    'application/json;charset=utf-8;'
  );
  showToast(`Exportados ${records.length} registro(s) en JSON`, 'download');
}

export function updateExportSummary() {
  const summaryEl = $('eSummary');
  if (summaryEl) {
    const { scope, month, records } = getCurrentSelection();
    const label = scope === 'all' ? 'registro(s) del historial' : 'evento(s) consolidado(s)';
    const monthSuffix = month ? ` (${formatMonthLabel(month)})` : '';
    summaryEl.textContent = `${records.length} ${label}${monthSuffix} listo(s) para descargar.`;
  }
  updateCierreExportSummary();
  updateNotificacionesExportSummary();
}

function syncExportCierreMonthOptions() {
  const monthEl = $('eCierreMonth');
  if (!monthEl) return '';
  const monthSet = new Set(getAvailableMonths(store.rows, { includeCurrentMonth: true }));
  for (const cierre of cachedCierres) {
    const monthKey = resolveCierreFechaIso(cierre).slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      monthSet.add(monthKey);
    }
  }
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  return syncMonthSelectOptions(monthEl, months, {
    selectedValue: monthEl.value || '',
    allLabel: 'Todos los meses',
    allPosition: 'first',
    currentMonth: getLocalMonthKey(),
  });
}

export function updateCierreExportSummary() {
  const month = syncExportCierreMonthOptions();
  const date = ($('eCierreDate')?.value || '').trim();
  const summaryEl = $('eCierreSummary');
  if (!summaryEl) return;

  if (migrationRequiredCierres) {
    summaryEl.textContent =
      'El almacenamiento de cierres requiere ejecutar la migración de base de datos.';
    return;
  }

  if (hasLoadedCierres) {
    const filtered = cachedCierres.filter((item) => {
      const iso = resolveCierreFechaIso(item);
      if (date) return iso === date;
      if (month) return iso.slice(0, 7) === month;
      return true;
    });
    const count = filtered.length;
    if (count === 0) {
      summaryEl.textContent =
        date || month
          ? 'No hay cierres de jornada guardados para el filtro seleccionado.'
          : 'Aún no hay cierres de jornada guardados.';
      return;
    }
    if (date) {
      summaryEl.textContent = `${count} cierre(s) de jornada encontrado(s) para la fecha ${date}, listo(s) para descargar.`;
      return;
    }
    if (month) {
      summaryEl.textContent = `${count} cierre(s) de jornada guardado(s) (${formatMonthLabel(month)}), listo(s) para descargar.`;
      return;
    }
    summaryEl.textContent = `${count} cierre(s) de jornada guardado(s) listo(s) para descargar.`;
    return;
  }

  if (date) {
    summaryEl.textContent = `Cierres de jornada filtrados por fecha ${date} listos para descargar.`;
    return;
  }
  if (month) {
    summaryEl.textContent = `Cierres de jornada (${formatMonthLabel(month)}) listos para descargar.`;
    return;
  }
  summaryEl.textContent = 'Todos los cierres de jornada guardados listos para descargar.';
}

export async function refreshCierresAvailability() {
  try {
    const res = await fetchCierres(store.apiBaseUrl, { limit: 200 });
    if (res?.migrationRequired) {
      migrationRequiredCierres = true;
      hasLoadedCierres = false;
      updateCierreExportSummary();
      return;
    }
    migrationRequiredCierres = false;
    cachedCierres = Array.isArray(res?.data) ? res.data : [];
    hasLoadedCierres = true;
    updateCierreExportSummary();
  } catch {
    // Keep existing summary when offline or unavailable
  }
}

async function exportCierresDataset(format) {
  if (isExportingCierres) return;
  const excelBtn = $('btnExportCierresExcel');
  const csvBtn = $('btnExportCierresCsv');
  const jsonBtn = $('btnExportCierresJson');
  const selectedDate = ($('eCierreDate')?.value || '').trim();
  const selectedMonth = ($('eCierreMonth')?.value || '').trim();
  const queryMonth = selectedDate ? selectedDate.slice(0, 7) : selectedMonth;

  isExportingCierres = true;
  if (excelBtn) excelBtn.disabled = true;
  if (csvBtn) csvBtn.disabled = true;
  if (jsonBtn) jsonBtn.disabled = true;

  try {
    const res = await fetchCierres(store.apiBaseUrl, {
      limit: 200,
      ...(queryMonth ? { month: queryMonth } : {}),
    });
    if (res?.migrationRequired) {
      migrationRequiredCierres = true;
      hasLoadedCierres = false;
      updateCierreExportSummary();
      showToast(
        'El almacenamiento de cierres requiere ejecutar la migración de base de datos',
        'alert-triangle'
      );
      return;
    }

    let items = Array.isArray(res?.data) ? res.data : [];
    if (!queryMonth) {
      migrationRequiredCierres = false;
      cachedCierres = items;
      hasLoadedCierres = true;
      updateCierreExportSummary();
    }
    if (selectedDate) {
      items = items.filter((item) => resolveCierreFechaIso(item) === selectedDate);
    }

    if (!items.length) {
      showToast('No hay cierres guardados para el filtro seleccionado', 'alert-triangle');
      return;
    }

    if (format === 'xlsx') {
      const xlsxBytes = buildCierresXlsx(items, {
        month: selectedMonth,
        date: selectedDate,
      });
      const filename = buildCierresExportFilename('xlsx', {
        month: selectedMonth,
        date: selectedDate,
      });
      triggerDownload(xlsxBytes, filename, XLSX_MIME_TYPE);
      showToast(`Exportados ${items.length} cierre(s) en Excel (.xlsx)`, 'download');
      return;
    }

    if (format === 'csv') {
      const csv = buildCierresCsv(items);
      const filename = buildCierresExportFilename('csv', {
        month: selectedMonth,
        date: selectedDate,
      });
      triggerDownload(csv, filename, 'text/csv;charset=utf-8;');
      showToast(`Exportados ${items.length} cierre(s) en CSV`, 'download');
      return;
    }

    const json = buildCierresJson(items, {
      month: selectedMonth || null,
      date: selectedDate || null,
    });
    const filename = buildCierresExportFilename('json', {
      month: selectedMonth,
      date: selectedDate,
    });
    triggerDownload(json, filename, 'application/json;charset=utf-8;');
    showToast(`Exportados ${items.length} cierre(s) en JSON`, 'download');
  } catch (err) {
    showToast(err?.message || 'Error al exportar cierres', 'alert-triangle');
  } finally {
    isExportingCierres = false;
    if (excelBtn) excelBtn.disabled = false;
    if (csvBtn) csvBtn.disabled = false;
    if (jsonBtn) jsonBtn.disabled = false;
  }
}

export function initExportView() {
  $('eScope').addEventListener('change', updateExportSummary);
  $('eStatus').addEventListener('change', updateExportSummary);
  $('eMonth')?.addEventListener('change', updateExportSummary);
  $('btnExportExcel')?.addEventListener('click', () => exportDataset('xlsx'));
  $('btnExportCsv').addEventListener('click', () => exportDataset('csv'));
  $('btnExportJson').addEventListener('click', () => exportDataset('json'));
  $('eCierreMonth')?.addEventListener('change', updateCierreExportSummary);
  $('eCierreDate')?.addEventListener('change', updateCierreExportSummary);
  $('btnExportCierresExcel')?.addEventListener('click', () => exportCierresDataset('xlsx'));
  $('btnExportCierresCsv')?.addEventListener('click', () => exportCierresDataset('csv'));
  $('btnExportCierresJson')?.addEventListener('click', () => exportCierresDataset('json'));
  $('eOrdenesSaeMonth')?.addEventListener('change', updateOrdenesSaeExportSummary);
  $('eOrdenesSaeAnalista')?.addEventListener('change', updateOrdenesSaeExportSummary);
  $('btnExportOrdenesSaeExcel')?.addEventListener('click', () => exportOrdenesSaeDataset('xlsx'));
  $('btnExportOrdenesSaeCsv')?.addEventListener('click', () => exportOrdenesSaeDataset('csv'));
  $('btnExportOrdenesSaeJson')?.addEventListener('click', () => exportOrdenesSaeDataset('json'));
  $('eNotifMonth')?.addEventListener('change', updateNotificacionesExportSummary);
  $('eNotifCategoria')?.addEventListener('change', updateNotificacionesExportSummary);
  $('eNotifDate')?.addEventListener('change', updateNotificacionesExportSummary);
  $('btnExportNotificacionesExcel')?.addEventListener('click', () =>
    exportNotificacionesDataset('xlsx')
  );
  $('btnExportNotificacionesJson')?.addEventListener('click', () =>
    exportNotificacionesDataset('json')
  );
  updateExportSummary();
}

function getOrdenSaeMonth(order) {
  const ref = String(
    order?.fechaFinalizacion || order?.fechaInicio || order?.fechaRegistro || ''
  ).trim();
  const key = ref.slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? key : '';
}

function syncExportOrdenesSaeOptions() {
  const monthEl = $('eOrdenesSaeMonth');
  let selectedMonth = monthEl?.value || '';
  if (monthEl) {
    const monthSet = new Set([getLocalMonthKey()]);
    for (const item of cachedOrdenesSae) {
      const m = getOrdenSaeMonth(item);
      if (m) monthSet.add(m);
    }
    const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
    selectedMonth = syncMonthSelectOptions(monthEl, months, {
      selectedValue: selectedMonth,
      allLabel: 'Todos los meses',
      allPosition: 'first',
      currentMonth: getLocalMonthKey(),
    });
  }

  const anaEl = $('eOrdenesSaeAnalista');
  let selectedAna = anaEl?.value || '';
  if (anaEl) {
    const seen = new Map();
    for (const item of cachedOrdenesSae) {
      const label = String(item?.analistaNombre || item?.loginFinalizacion || '').trim();
      if (!label) continue;
      const key = item?.analistaId ? `id:${item.analistaId}` : `name:${label}`;
      if (!seen.has(key)) seen.set(key, { value: key, label });
    }
    const opts = Array.from(seen.values()).sort((a, b) => a.label.localeCompare(b.label, 'es'));
    const valid = new Set(opts.map((o) => o.value));
    selectedAna = valid.has(selectedAna) ? selectedAna : '';
    anaEl.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = 'Todos los analistas';
    anaEl.appendChild(allOpt);
    for (const item of opts) {
      const opt = document.createElement('option');
      opt.value = item.value;
      opt.textContent = item.label;
      anaEl.appendChild(opt);
    }
    anaEl.value = selectedAna;
  }

  return { month: selectedMonth, analista: selectedAna };
}

function filterCachedOrdenesSae(items, { month = '', analista = '' } = {}) {
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (month && getOrdenSaeMonth(item) !== month) return false;
    if (analista) {
      const label = String(item?.analistaNombre || item?.loginFinalizacion || '').trim();
      const key = item?.analistaId ? `id:${item.analistaId}` : `name:${label}`;
      if (key !== analista) return false;
    }
    return true;
  });
}

export function updateOrdenesSaeExportSummary() {
  const { month, analista } = syncExportOrdenesSaeOptions();
  const summaryEl = $('eOrdenesSaeSummary');
  if (!summaryEl) return;

  if (hasLoadedOrdenesSae) {
    const filtered = filterCachedOrdenesSae(cachedOrdenesSae, { month, analista });
    if (filtered.length === 0) {
      summaryEl.textContent =
        month || analista
          ? 'No hay órdenes SAE finalizadas para el filtro seleccionado.'
          : 'Aún no hay órdenes SAE finalizadas registradas.';
      return;
    }
    const monthPart = month ? ` (${formatMonthLabel(month)})` : '';
    summaryEl.textContent = `${filtered.length} orden(es) SAE finalizada(s)${monthPart} lista(s) para descargar.`;
    return;
  }

  summaryEl.textContent = month
    ? `Órdenes SAE finalizadas (${formatMonthLabel(month)}) listas para descargar.`
    : 'Todas las órdenes SAE finalizadas listas para descargar.';
}

export async function refreshOrdenesSaeAvailability() {
  try {
    const res = await fetchOrdenesSae(store.apiBaseUrl, {
      limit: 500,
      role: AUTH_ROLES.ADMIN,
    });
    cachedOrdenesSae = Array.isArray(res?.data) ? res.data : [];
    hasLoadedOrdenesSae = true;
    updateOrdenesSaeExportSummary();
  } catch {
    // Keep existing summary when offline or unavailable
  }
}

async function exportOrdenesSaeDataset(format) {
  if (isExportingOrdenesSae) return;
  const excelBtn = $('btnExportOrdenesSaeExcel');
  const csvBtn = $('btnExportOrdenesSaeCsv');
  const jsonBtn = $('btnExportOrdenesSaeJson');
  const selectedMonth = ($('eOrdenesSaeMonth')?.value || '').trim();
  const anaEl = $('eOrdenesSaeAnalista');
  const selectedAna = (anaEl?.value || '').trim();
  const anaOpt = anaEl?.options?.find?.((o) => o.value === selectedAna);
  const analistaLabel = selectedAna ? anaOpt?.textContent || '' : '';

  isExportingOrdenesSae = true;
  if (excelBtn) excelBtn.disabled = true;
  if (csvBtn) csvBtn.disabled = true;
  if (jsonBtn) jsonBtn.disabled = true;

  try {
    const res = await fetchOrdenesSae(store.apiBaseUrl, {
      limit: 500,
      role: AUTH_ROLES.ADMIN,
    });
    cachedOrdenesSae = Array.isArray(res?.data) ? res.data : [];
    hasLoadedOrdenesSae = true;
    updateOrdenesSaeExportSummary();

    const items = filterCachedOrdenesSae(cachedOrdenesSae, {
      month: selectedMonth,
      analista: selectedAna,
    });
    if (!items.length) {
      showToast('No hay órdenes SAE finalizadas para el filtro seleccionado', 'alert-triangle');
      return;
    }

    if (format === 'xlsx') {
      const bytes = buildOrdenesSaeXlsx(items, {
        month: selectedMonth,
        analistaLabel,
      });
      triggerDownload(
        bytes,
        buildOrdenesSaeExportFilename('xlsx', { month: selectedMonth }),
        XLSX_MIME_TYPE
      );
      showToast(`Exportadas ${items.length} orden(es) SAE en Excel (.xlsx)`, 'download');
      return;
    }

    if (format === 'csv') {
      const csv = buildOrdenesSaeCsv(items);
      triggerDownload(
        csv,
        buildOrdenesSaeExportFilename('csv', { month: selectedMonth }),
        'text/csv;charset=utf-8;'
      );
      showToast(`Exportadas ${items.length} orden(es) SAE en CSV`, 'download');
      return;
    }

    const json = buildOrdenesSaeJson(items, {
      month: selectedMonth || null,
      analista: analistaLabel || null,
    });
    triggerDownload(
      json,
      buildOrdenesSaeExportFilename('json', { month: selectedMonth }),
      'application/json;charset=utf-8;'
    );
    showToast(`Exportadas ${items.length} orden(es) SAE en JSON`, 'download');
  } catch (err) {
    showToast(err?.message || 'Error al exportar órdenes SAE', 'alert-triangle');
  } finally {
    isExportingOrdenesSae = false;
    if (excelBtn) excelBtn.disabled = false;
    if (csvBtn) csvBtn.disabled = false;
    if (jsonBtn) jsonBtn.disabled = false;
  }
}

function getNotifDateIso(item) {
  const created = String(item?.createdAt || '').trim();
  const match = created.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function syncExportNotificacionesOptions() {
  const monthEl = $('eNotifMonth');
  let selectedMonth = monthEl?.value || '';
  if (monthEl) {
    const monthSet = new Set([getLocalMonthKey()]);
    for (const item of cachedNotificaciones) {
      const m = getNotifDateIso(item).slice(0, 7);
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
        monthSet.add(m);
      }
    }
    const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
    selectedMonth = syncMonthSelectOptions(monthEl, months, {
      selectedValue: selectedMonth,
      allLabel: 'Todos los meses',
      allPosition: 'first',
      currentMonth: getLocalMonthKey(),
    });
  }
  const categoria = ($('eNotifCategoria')?.value || '').trim();
  const date = ($('eNotifDate')?.value || '').trim();
  return { month: selectedMonth, categoria, date };
}

function filterCachedNotificaciones(items, { month = '', categoria = '', date = '' } = {}) {
  return (Array.isArray(items) ? items : []).filter((item) => {
    const iso = getNotifDateIso(item);
    if (date && iso !== date) return false;
    if (!date && month && iso.slice(0, 7) !== month) return false;
    if (categoria && String(item?.categoria || '').trim().toLowerCase() !== categoria) {
      return false;
    }
    return true;
  });
}

export function updateNotificacionesExportSummary() {
  const { month, categoria, date } = syncExportNotificacionesOptions();
  const summaryEl = $('eNotifSummary');
  if (!summaryEl) return;

  if (hasLoadedNotificaciones) {
    const filtered = filterCachedNotificaciones(cachedNotificaciones, {
      month,
      categoria,
      date,
    });
    if (filtered.length === 0) {
      summaryEl.textContent =
        month || categoria || date
          ? 'No hay notificaciones guardadas para el filtro seleccionado.'
          : 'Aún no hay notificaciones registradas.';
      return;
    }
    if (date) {
      summaryEl.textContent = `${filtered.length} notificación(es) encontrada(s) para la fecha ${date}, lista(s) para descargar.`;
      return;
    }
    if (month) {
      summaryEl.textContent = `${filtered.length} notificación(es) guardada(s) (${formatMonthLabel(month)}), lista(s) para descargar.`;
      return;
    }
    summaryEl.textContent = `${filtered.length} notificación(es) guardada(s) lista(s) para descargar.`;
    return;
  }

  if (date) {
    summaryEl.textContent = `Notificaciones filtradas por fecha ${date} listas para descargar.`;
    return;
  }
  if (month) {
    summaryEl.textContent = `Notificaciones (${formatMonthLabel(month)}) listas para descargar.`;
    return;
  }
  summaryEl.textContent = 'Todas las notificaciones guardadas listas para descargar.';
}

export async function refreshNotificacionesAvailability() {
  try {
    const res = await fetchNotificaciones(store.apiBaseUrl, { limit: 1000 });
    cachedNotificaciones = Array.isArray(res?.data) ? res.data : [];
    hasLoadedNotificaciones = true;
    updateNotificacionesExportSummary();
  } catch {
    // Keep existing summary when offline or unavailable
  }
}

async function exportNotificacionesDataset(format = 'json') {
  if (isExportingNotificaciones) return;
  const excelBtn = $('btnExportNotificacionesExcel');
  const jsonBtn = $('btnExportNotificacionesJson');
  const selectedMonth = ($('eNotifMonth')?.value || '').trim();
  const selectedCategoria = ($('eNotifCategoria')?.value || '').trim();
  const selectedDate = ($('eNotifDate')?.value || '').trim();
  const queryMonth = selectedDate ? '' : selectedMonth;

  isExportingNotificaciones = true;
  if (excelBtn) excelBtn.disabled = true;
  if (jsonBtn) jsonBtn.disabled = true;

  try {
    const res = await fetchNotificaciones(store.apiBaseUrl, {
      limit: 1000,
      ...(queryMonth ? { month: queryMonth } : {}),
      ...(selectedDate ? { date: selectedDate } : {}),
      ...(selectedCategoria ? { categoria: selectedCategoria } : {}),
    });
    const items = Array.isArray(res?.data) ? res.data : [];
    if (!queryMonth && !selectedDate && !selectedCategoria) {
      cachedNotificaciones = items;
      hasLoadedNotificaciones = true;
      updateNotificacionesExportSummary();
    }
    if (!items.length) {
      showToast('No hay notificaciones guardadas para el filtro seleccionado', 'alert-triangle');
      return;
    }

    if (format === 'xlsx') {
      const xlsxBytes = buildNotificacionesXlsx(items, {
        month: selectedMonth,
        date: selectedDate,
        categoria: selectedCategoria,
      });
      const filename = buildNotificacionesExportFilename('xlsx', {
        month: selectedMonth,
        date: selectedDate,
        categoria: selectedCategoria,
      });
      triggerDownload(xlsxBytes, filename, XLSX_MIME_TYPE);
      showToast(`Exportadas ${items.length} notificación(es) en Excel (.xlsx)`, 'download');
      return;
    }

    const json = buildNotificacionesJson(items, {
      month: selectedMonth || null,
      date: selectedDate || null,
      categoria: selectedCategoria || null,
    });
    const filename = buildNotificacionesExportFilename('json', {
      month: selectedMonth,
      date: selectedDate,
      categoria: selectedCategoria,
    });
    triggerDownload(json, filename, 'application/json;charset=utf-8;');
    showToast(`Exportadas ${items.length} notificación(es) en JSON`, 'download');
  } catch (err) {
    showToast(err?.message || 'Error al exportar notificaciones', 'alert-triangle');
  } finally {
    isExportingNotificaciones = false;
    if (excelBtn) excelBtn.disabled = false;
    if (jsonBtn) jsonBtn.disabled = false;
  }
}
