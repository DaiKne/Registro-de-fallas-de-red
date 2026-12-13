import {
  XLSX_MIME_TYPE,
  buildCierresCsv,
  buildCierresExportFilename,
  buildCierresJson,
  buildCierresXlsx,
  buildCsv,
  buildExportFilename,
  buildJson,
  buildReportesXlsx,
  filterExportRecords,
} from '../domain/export.js';
import {
  formatMonthLabel,
  getAvailableMonths,
  getLocalMonthKey,
} from '../domain/records.js';
import { fetchCierres } from '../services/api.js';
import { getConsolidated, store } from '../state/store.js';
import { $, showToast, syncMonthSelectOptions, triggerDownload } from './dom.js';

let isExportingCierres = false;
let cachedCierres = [];
let hasLoadedCierres = false;
let migrationRequiredCierres = false;

export function resetExportCierresCache() {
  cachedCierres = [];
  hasLoadedCierres = false;
  migrationRequiredCierres = false;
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
  updateExportSummary();
}
