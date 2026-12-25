import { filterRecordsByMonth, formatMonthLabel } from './records.js';
import {
  colIndexToLetter,
  computeColumnWidth,
  createWorkbook,
  estimateWrappedRowHeight,
} from './xlsx.js';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const EXPORT_COLUMNS = [
  { key: 'id', label: 'ID Evento' },
  { key: 'estado', label: 'Estado' },
  { key: 'analista', label: 'Analista' },
  { key: 'fecha', label: 'Fecha Inicio' },
  { key: 'hora', label: 'Hora Inicio' },
  { key: 'horaAccion', label: 'Hora Acción' },
  { key: 'tipoFalla', label: 'Tipo de Falla' },
  { key: 'olt', label: 'Equipo / HUB / OLT' },
  { key: 'tarjeta', label: 'Tarjeta' },
  { key: 'pon', label: 'PON' },
  { key: 'cajaNap', label: 'Caja NAP' },
  { key: 'coordenadasNap', label: 'Coordenadas NAP' },
  { key: 'usuarios', label: 'Usuarios' },
  { key: 'ticket', label: 'Ticket' },
  { key: 'tiempoAfectacion', label: 'Tiempo Afectación' },
  { key: 'observacion', label: 'Observación' },
  { key: 'fechaActualizacion', label: 'Fecha Actualización' },
  { key: 'observacionActualizacion', label: 'Observación Actualización' },
  { key: 'acciones', label: 'Acciones' },
  { key: 'timestamp', label: 'Timestamp' },
];

function extractCorrelativoNumber(id) {
  const str = String(id || '');
  const parts = str.split('-');
  const raw = parts.length === 3 ? parts[2] : str;
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Sorts records descending by timestamp (newest first), falling back to numeric correlativo.
 */
export function sortExportRecordsDescending(records = []) {
  return [...records].sort((a, b) => {
    const tA = new Date(a?.timestamp).getTime();
    const tB = new Date(b?.timestamp).getTime();
    const validA = !Number.isNaN(tA);
    const validB = !Number.isNaN(tB);
    if (validA && validB && tB !== tA) {
      return tB - tA;
    }
    if (validA !== validB) {
      return validB ? 1 : -1;
    }
    return extractCorrelativoNumber(b?.id) - extractCorrelativoNumber(a?.id);
  });
}

/**
 * Selects, filters, and sorts records in descending order according to export scope, status, and month filters.
 */
export function filterExportRecords({
  rows = [],
  consolidated = [],
  scope = 'consolidated',
  status = '',
  month = '',
}) {
  const source = scope === 'all' ? rows : consolidated;
  let filtered = filterRecordsByMonth(source, month);
  if (status === 'ACTIVOS') {
    filtered = filtered.filter((record) => record.estado !== 'FINALIZACION');
  } else if (status) {
    filtered = filtered.filter((record) => record.estado === status);
  }
  return sortExportRecordsDescending(filtered);
}

/**
 * Escapes a single cell value according to RFC 4180 CSV rules for the given delimiter.
 */
export function escapeCsvCell(value, delimiter = ';') {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (str.includes(delimiter) || /["\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Builds a UTF-8 BOM CSV string ready for Excel (Spanish locale semicolon delimiter by default).
 */
export function buildCsv(records, { delimiter = ';' } = {}) {
  const header = EXPORT_COLUMNS.map((col) => escapeCsvCell(col.label, delimiter)).join(delimiter);
  const lines = records.map((record) =>
    EXPORT_COLUMNS.map((col) => escapeCsvCell(record?.[col.key] ?? '', delimiter)).join(delimiter)
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

/**
 * Serializes records to formatted JSON.
 */
export function buildJson(records) {
  return JSON.stringify(records, null, 2);
}

/**
 * Generates a dated (or month-scoped) filename for the exported dataset.
 */
export function buildExportFilename(scope, extension, date = new Date(), month = '') {
  const cleanMonth = String(month ?? '').trim();
  const periodPart = /^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)
    ? cleanMonth
    : date.toISOString().slice(0, 10);
  const scopeLabel = scope === 'all' ? 'historial' : 'consolidado';
  return `noc-wave-fallas-${scopeLabel}-${periodPart}.${extension}`;
}

export const CIERRE_EXPORT_COLUMNS = [
  { key: 'id', label: 'ID' },
  { key: 'turno', label: 'Turno' },
  { key: 'fecha', label: 'Fecha' },
  { key: 'fechaIso', label: 'Fecha ISO' },
  { key: 'hora', label: 'Hora' },
  { key: 'analistaNombre', label: 'Analista' },
  { key: 'proveedor', label: 'Proveedor' },
  { key: 'antenas', label: 'Antenas' },
  { key: 'adicional', label: 'Adicional' },
  { key: 'totalEventos', label: 'Total Eventos', getValue: (c) => c?.resumen?.totalEventos ?? '' },
  { key: 'activos', label: 'Activos', getValue: (c) => c?.resumen?.activos ?? '' },
  { key: 'finalizados', label: 'Finalizados', getValue: (c) => c?.resumen?.finalizados ?? '' },
  { key: 'mensajeCompleto', label: 'Mensaje Completo' },
  { key: 'createdAt', label: 'Creado' },
];

/**
 * Builds a UTF-8 BOM CSV string for saved shift closings (Spanish Excel semicolon delimiter).
 */
export function buildCierresCsv(cierres = [], { delimiter = ';' } = {}) {
  const header = CIERRE_EXPORT_COLUMNS.map((col) => escapeCsvCell(col.label, delimiter)).join(delimiter);
  const lines = cierres.map((cierre) =>
    CIERRE_EXPORT_COLUMNS.map((col) => {
      const value = col.getValue ? col.getValue(cierre) : (cierre?.[col.key] ?? '');
      return escapeCsvCell(value, delimiter);
    }).join(delimiter)
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

/**
 * Serializes saved shift closings with export metadata to formatted JSON.
 */
export function buildCierresJson(
  cierres = [],
  { month = null, date = null, exportedAt = new Date().toISOString() } = {}
) {
  return JSON.stringify(
    {
      exportedAt,
      month: month || null,
      date: date || null,
      count: cierres.length,
      cierres,
    },
    null,
    2
  );
}

/**
 * Generates a filter-aware filename for exported shift closings.
 */
export function buildCierresExportFilename(extension, { month = '', date = '' } = {}) {
  const cleanDate = String(date ?? '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(cleanDate)) {
    return `cierres_jornada_${cleanDate}.${extension}`;
  }
  const cleanMonth = String(month ?? '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)) {
    return `cierres_jornada_${cleanMonth}.${extension}`;
  }
  return `cierres_jornada.${extension}`;
}

const EXCEL_PALETTE = {
  navy: 'FF112236',
  navyAccent: 'FF1D3857',
  slate: 'FF436280',
  ice: 'FFA3BAD2',
  surface: 'FFDBE4ED',
  grid: 'FFD7E1EC',
  zebra: 'FFF8FAFC',
  white: 'FFFFFFFF',
  inicioBg: 'FFFEF3C7',
  inicioFg: 'FFB45309',
  kpiAmberBg: 'FFFFFBEB',
  actBg: 'FFDBEAFE',
  actFg: 'FF1E40AF',
  kpiBlueBg: 'FFEFF6FF',
  finBg: 'FFD1FAE5',
  finFg: 'FF047857',
  kpiGreenBg: 'FFECFDF5',
  dangerFg: 'FF991B1B',
  kpiRedBg: 'FFFEE2E2',
  nocturnoBg: 'FFE0E7FF',
  nocturnoFg: 'FF312E81',
  diurnoFg: 'FF92400E',
};

function parseOptionalNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(num) ? num : null;
}

function formatGeneratedTimestamp(date) {
  const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const dd = String(safe.getDate()).padStart(2, '0');
  const mm = String(safe.getMonth() + 1).padStart(2, '0');
  const yyyy = safe.getFullYear();
  const hh = String(safe.getHours()).padStart(2, '0');
  const min = String(safe.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

function createWorkbookTheme(wb) {
  const { styles } = wb;
  const gridBorder = {
    left: { style: 'thin', color: EXCEL_PALETTE.grid },
    right: { style: 'thin', color: EXCEL_PALETTE.grid },
    top: { style: 'thin', color: EXCEL_PALETTE.grid },
    bottom: { style: 'thin', color: EXCEL_PALETTE.grid },
  };
  const headerBorder = {
    left: { style: 'thin', color: EXCEL_PALETTE.navyAccent },
    right: { style: 'thin', color: EXCEL_PALETTE.navyAccent },
    top: { style: 'thin', color: EXCEL_PALETTE.navy },
    bottom: { style: 'medium', color: EXCEL_PALETTE.ice },
  };
  const footerBorder = {
    left: { style: 'thin', color: EXCEL_PALETTE.ice },
    right: { style: 'thin', color: EXCEL_PALETTE.ice },
    top: { style: 'medium', color: EXCEL_PALETTE.navy },
    bottom: { style: 'double', color: EXCEL_PALETTE.navy },
  };
  const kpiLabelBorder = {
    left: { style: 'thin', color: EXCEL_PALETTE.ice },
    right: { style: 'thin', color: EXCEL_PALETTE.ice },
    top: { style: 'thin', color: EXCEL_PALETTE.ice },
  };
  const kpiValueBorder = {
    left: { style: 'thin', color: EXCEL_PALETTE.ice },
    right: { style: 'thin', color: EXCEL_PALETTE.ice },
    bottom: { style: 'medium', color: EXCEL_PALETTE.ice },
  };

  const bannerTitle = styles.registerStyle({
    font: { name: 'Calibri', size: 15, bold: true, color: EXCEL_PALETTE.white },
    fill: { fgColor: EXCEL_PALETTE.navy },
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  const bannerSubtitle = styles.registerStyle({
    font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.surface },
    fill: { fgColor: EXCEL_PALETTE.navyAccent },
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  const sectionTitle = styles.registerStyle({
    font: { name: 'Calibri', size: 11, bold: true, color: EXCEL_PALETTE.navy },
    fill: { fgColor: EXCEL_PALETTE.surface },
    border: {
      left: { style: 'medium', color: EXCEL_PALETTE.navy },
      top: { style: 'thin', color: EXCEL_PALETTE.ice },
      bottom: { style: 'thin', color: EXCEL_PALETTE.ice },
      right: { style: 'thin', color: EXCEL_PALETTE.ice },
    },
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  const tableHeader = styles.registerStyle({
    font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.white },
    fill: { fgColor: EXCEL_PALETTE.navy },
    border: headerBorder,
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
  });

  function makeKpiPair(bgColor, valueColor) {
    return {
      label: styles.registerStyle({
        font: { name: 'Calibri', size: 8, bold: true, color: EXCEL_PALETTE.slate },
        fill: { fgColor: bgColor },
        border: kpiLabelBorder,
        alignment: { horizontal: 'center', vertical: 'center' },
      }),
      value: styles.registerStyle({
        font: { name: 'Calibri', size: 14, bold: true, color: valueColor },
        fill: { fgColor: bgColor },
        border: kpiValueBorder,
        alignment: { horizontal: 'center', vertical: 'center' },
        numFmtId: 3,
      }),
    };
  }

  const kpi = {
    navy: makeKpiPair(EXCEL_PALETTE.zebra, EXCEL_PALETTE.navy),
    amber: makeKpiPair(EXCEL_PALETTE.kpiAmberBg, EXCEL_PALETTE.inicioFg),
    blue: makeKpiPair(EXCEL_PALETTE.kpiBlueBg, EXCEL_PALETTE.actFg),
    green: makeKpiPair(EXCEL_PALETTE.kpiGreenBg, EXCEL_PALETTE.finFg),
    red: makeKpiPair(EXCEL_PALETTE.kpiRedBg, EXCEL_PALETTE.dangerFg),
  };

  function makeZebraSet(bgColor) {
    return {
      left: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'left', vertical: 'top' },
      }),
      wrap: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'left', vertical: 'top', wrapText: true },
      }),
      center: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'center', vertical: 'top' },
      }),
      boldCenter: styles.registerStyle({
        font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'center', vertical: 'top' },
      }),
      boldLeft: styles.registerStyle({
        font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'left', vertical: 'top' },
      }),
      number: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'right', vertical: 'top' },
        numFmtId: 3,
      }),
      numberCenter: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.navy },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'center', vertical: 'top' },
        numFmtId: 3,
      }),
      percent: styles.registerStyle({
        font: { name: 'Calibri', size: 10, color: EXCEL_PALETTE.slate },
        fill: { fgColor: bgColor },
        border: gridBorder,
        alignment: { horizontal: 'right', vertical: 'top' },
        numFmtId: 164,
      }),
    };
  }

  const rowEven = makeZebraSet(EXCEL_PALETTE.white);
  const rowOdd = makeZebraSet(EXCEL_PALETTE.zebra);

  const pills = {
    INICIO: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.inicioFg },
      fill: { fgColor: EXCEL_PALETTE.inicioBg },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
    ACTUALIZACION: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.actFg },
      fill: { fgColor: EXCEL_PALETTE.actBg },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
    FINALIZACION: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.finFg },
      fill: { fgColor: EXCEL_PALETTE.finBg },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
    DIURNO: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.diurnoFg },
      fill: { fgColor: EXCEL_PALETTE.inicioBg },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
    NOCTURNO: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.nocturnoFg },
      fill: { fgColor: EXCEL_PALETTE.nocturnoBg },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
    DEFAULT_PILL: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
      fill: { fgColor: EXCEL_PALETTE.surface },
      border: gridBorder,
      alignment: { horizontal: 'center', vertical: 'top' },
    }),
  };

  const countAmber = styles.registerStyle({
    font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.inicioFg },
    fill: { fgColor: EXCEL_PALETTE.kpiAmberBg },
    border: gridBorder,
    alignment: { horizontal: 'center', vertical: 'top' },
    numFmtId: 3,
  });
  const countGreen = styles.registerStyle({
    font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.finFg },
    fill: { fgColor: EXCEL_PALETTE.kpiGreenBg },
    border: gridBorder,
    alignment: { horizontal: 'center', vertical: 'top' },
    numFmtId: 3,
  });
  const countRed = styles.registerStyle({
    font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.dangerFg },
    fill: { fgColor: EXCEL_PALETTE.kpiRedBg },
    border: gridBorder,
    alignment: { horizontal: 'center', vertical: 'top' },
    numFmtId: 3,
  });

  const footer = {
    left: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
      fill: { fgColor: EXCEL_PALETTE.surface },
      border: footerBorder,
      alignment: { horizontal: 'left', vertical: 'center' },
    }),
    center: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
      fill: { fgColor: EXCEL_PALETTE.surface },
      border: footerBorder,
      alignment: { horizontal: 'center', vertical: 'center' },
      numFmtId: 3,
    }),
    number: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
      fill: { fgColor: EXCEL_PALETTE.surface },
      border: footerBorder,
      alignment: { horizontal: 'right', vertical: 'center' },
      numFmtId: 3,
    }),
    percent: styles.registerStyle({
      font: { name: 'Calibri', size: 10, bold: true, color: EXCEL_PALETTE.navy },
      fill: { fgColor: EXCEL_PALETTE.surface },
      border: footerBorder,
      alignment: { horizontal: 'right', vertical: 'center' },
      numFmtId: 164,
    }),
  };

  return {
    bannerTitle,
    bannerSubtitle,
    sectionTitle,
    tableHeader,
    kpi,
    rowEven,
    rowOdd,
    pills,
    countAmber,
    countGreen,
    countRed,
    footer,
  };
}

function renderKpiStrip(sheet, cards = [], labelRow = 4, valueRow = 5) {
  sheet.setRowHeight(labelRow, 18);
  sheet.setRowHeight(valueRow, 28);
  for (const card of cards) {
    sheet.setCell(labelRow, card.startCol, card.label, { style: card.styles.label });
    sheet.merge(labelRow, card.startCol, labelRow, card.endCol, card.styles.label);
    sheet.setCell(valueRow, card.startCol, card.value, {
      style: card.styles.value,
      formula: card.formula || undefined,
      type: card.formula ? undefined : 'n',
    });
    sheet.merge(valueRow, card.startCol, valueRow, card.endCol, card.styles.value);
  }
}

function getEstadoPillStyle(theme, estado) {
  const key = String(estado || '').trim().toUpperCase();
  return theme.pills[key] || null;
}

function getTurnoPillStyle(theme, turno) {
  const key = String(turno || '').trim().toUpperCase();
  if (key === 'DIURNO') return theme.pills.DIURNO;
  if (key === 'NOCTURNO') return theme.pills.NOCTURNO;
  return theme.pills.DEFAULT_PILL;
}

/**
 * Renders a formatted summary table block on the Resumen sheet and returns the next free row index.
 */
function renderSummarySection(sheet, theme, startRow, { title, headers, rows, totalRow, colWidthsTracker }) {
  const totalCols = headers.length;
  sheet.setRowHeight(startRow, 24);
  sheet.setCell(startRow, 1, title, { style: theme.sectionTitle });
  sheet.merge(startRow, 1, startRow, totalCols, theme.sectionTitle);

  const headerRow = startRow + 1;
  sheet.setRowHeight(headerRow, 24);
  for (let c = 0; c < totalCols; c++) {
    sheet.setCell(headerRow, c + 1, headers[c], { style: theme.tableHeader });
    colWidthsTracker[c].push(headers[c]);
  }

  let cursor = headerRow + 1;
  rows.forEach((rowSpec, idx) => {
    const zebra = idx % 2 === 0 ? theme.rowEven : theme.rowOdd;
    sheet.setRowHeight(cursor, 21);
    rowSpec.cells.forEach((cell, cIdx) => {
      const colNum = cIdx + 1;
      const defaultStyle =
        cell.kind === 'number'
          ? zebra.number
          : cell.kind === 'percent'
            ? zebra.percent
            : cell.kind === 'center'
              ? zebra.center
              : zebra.left;
      const resolvedStyle = cell.style ?? defaultStyle;
      sheet.setCell(cursor, colNum, cell.value, {
        style: resolvedStyle,
        formula: cell.formula,
        type: cell.kind === 'number' || cell.kind === 'percent' ? 'n' : undefined,
      });
      if (cell.value !== null && cell.value !== undefined) {
        colWidthsTracker[cIdx].push(
          cell.kind === 'percent' ? '100.0%' : String(cell.value)
        );
      }
    });
    cursor++;
  });

  if (totalRow) {
    sheet.setRowHeight(cursor, 23);
    totalRow.forEach((cell, cIdx) => {
      const colNum = cIdx + 1;
      const resolvedStyle =
        cell.kind === 'number'
          ? theme.footer.number
          : cell.kind === 'percent'
            ? theme.footer.percent
            : theme.footer.left;
      sheet.setCell(cursor, colNum, cell.value, {
        style: resolvedStyle,
        formula: cell.formula,
        type: cell.kind === 'number' || cell.kind === 'percent' ? 'n' : undefined,
      });
    });
    cursor++;
  }

  return cursor + 1;
}

const REPORTES_COL_BOUNDS = {
  id: { min: 15, max: 20 },
  estado: { min: 15, max: 18 },
  analista: { min: 14, max: 26 },
  fecha: { min: 12, max: 14 },
  hora: { min: 11, max: 13 },
  horaAccion: { min: 12, max: 14 },
  tipoFalla: { min: 18, max: 28 },
  olt: { min: 22, max: 36 },
  tarjeta: { min: 10, max: 14 },
  pon: { min: 10, max: 14 },
  cajaNap: { min: 14, max: 26 },
  coordenadasNap: { min: 18, max: 26 },
  usuarios: { min: 11, max: 14 },
  ticket: { min: 13, max: 20 },
  tiempoAfectacion: { min: 15, max: 20 },
  observacion: { min: 26, max: 48 },
  fechaActualizacion: { min: 18, max: 22 },
  observacionActualizacion: { min: 26, max: 48 },
  acciones: { min: 22, max: 42 },
  timestamp: { min: 22, max: 26 },
};

const REPORTES_CENTERED_KEYS = new Set([
  'fecha',
  'hora',
  'horaAccion',
  'tarjeta',
  'pon',
  'ticket',
  'tiempoAfectacion',
  'fechaActualizacion',
]);

const REPORTES_WRAPPED_KEYS = new Set([
  'olt',
  'cajaNap',
  'coordenadasNap',
  'observacion',
  'observacionActualizacion',
  'acciones',
]);

/**
 * Builds an executive, multi-sheet styled .xlsx workbook for incident reports.
 */
export function buildReportesXlsx(
  records = [],
  { scope = 'consolidated', status = '', month = '', generatedAt = new Date() } = {}
) {
  const safeRecords = Array.isArray(records) ? records : [];
  const wb = createWorkbook({
    title: 'NOC Wave - Reporte de Fallas de Red',
    subject: 'Reporte de incidencias NOC',
    createdAt: generatedAt,
  });
  const theme = createWorkbookTheme(wb);

  const scopeText =
    scope === 'all' ? 'Historial completo' : 'Eventos consolidados (1 fila por incidente)';
  const statusText =
    status === 'ACTIVOS' ? 'Solo activos (sin finalizar)' : status || 'Todos los estados';
  const monthText = month ? formatMonthLabel(month) : 'Todos los meses';
  const subtitleText = `Alcance: ${scopeText}  |  Estado: ${statusText}  |  Período: ${monthText}  |  Generado: ${formatGeneratedTimestamp(generatedAt)}`;

  // --- Sheet 1: Reportes ---
  const sheet = wb.addSheet('Reportes', {
    tabColor: EXCEL_PALETTE.navy,
    orientation: 'landscape',
    freezeRows: 7,
    printTitleRows: [7, 7],
  });

  const totalCols = EXPORT_COLUMNS.length;
  sheet.setRowHeight(1, 34);
  sheet.setCell(1, 1, 'NOC WAVE  ·  REPORTE DE FALLAS DE RED', { style: theme.bannerTitle });
  sheet.merge(1, 1, 1, totalCols, theme.bannerTitle);

  sheet.setRowHeight(2, 22);
  sheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  sheet.merge(2, 1, 2, totalCols, theme.bannerSubtitle);

  sheet.setRowHeight(3, 8);
  sheet.setRowHeight(6, 8);

  const totalCount = safeRecords.length;
  let inicioCount = 0;
  let actCount = 0;
  let finCount = 0;
  let totalUsuarios = 0;
  for (const r of safeRecords) {
    const est = String(r?.estado || '').trim().toUpperCase();
    if (est === 'INICIO') inicioCount++;
    else if (est === 'ACTUALIZACION') actCount++;
    else if (est === 'FINALIZACION') finCount++;
    const usersNum = parseOptionalNumber(r?.usuarios);
    if (usersNum !== null) totalUsuarios += usersNum;
  }
  const activeCount = totalCount - finCount;

  const dataStartRow = 8;
  const dataEndRow = totalCount > 0 ? dataStartRow + totalCount - 1 : dataStartRow;
  const hasData = totalCount > 0;

  renderKpiStrip(sheet, [
    {
      startCol: 1,
      endCol: 2,
      label: 'TOTAL REGISTROS',
      value: totalCount,
      formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
    {
      startCol: 3,
      endCol: 4,
      label: 'ACTIVOS',
      value: activeCount,
      formula: hasData ? `COUNTIF(B${dataStartRow}:B${dataEndRow},"<>FINALIZACION")` : undefined,
      styles: theme.kpi.amber,
    },
    {
      startCol: 5,
      endCol: 6,
      label: 'EN INICIO',
      value: inicioCount,
      formula: hasData ? `COUNTIF(B${dataStartRow}:B${dataEndRow},"INICIO")` : undefined,
      styles: theme.kpi.amber,
    },
    {
      startCol: 7,
      endCol: 8,
      label: 'EN ACTUALIZACIÓN',
      value: actCount,
      formula: hasData ? `COUNTIF(B${dataStartRow}:B${dataEndRow},"ACTUALIZACION")` : undefined,
      styles: theme.kpi.blue,
    },
    {
      startCol: 9,
      endCol: 10,
      label: 'FINALIZADOS',
      value: finCount,
      formula: hasData ? `COUNTIF(B${dataStartRow}:B${dataEndRow},"FINALIZACION")` : undefined,
      styles: theme.kpi.green,
    },
    {
      startCol: 11,
      endCol: 13,
      label: 'USUARIOS AFECTADOS',
      value: totalUsuarios,
      formula: hasData ? `SUM(M${dataStartRow}:M${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
  ]);

  // Header row 7
  const headerRow = 7;
  sheet.setRowHeight(headerRow, 30);
  const colSamples = EXPORT_COLUMNS.map((col) => [col.label]);
  EXPORT_COLUMNS.forEach((col, idx) => {
    sheet.setCell(headerRow, idx + 1, col.label, { style: theme.tableHeader });
  });

  // Compute column widths upfront so dynamic row heights can use exact widths
  safeRecords.forEach((record) => {
    EXPORT_COLUMNS.forEach((col, idx) => {
      const val = record?.[col.key];
      if (val !== null && val !== undefined && val !== '') {
        colSamples[idx].push(String(val));
      }
    });
  });

  const colWidths = EXPORT_COLUMNS.map((col, idx) => {
    const bounds = REPORTES_COL_BOUNDS[col.key] || { min: 12, max: 32 };
    return computeColumnWidth(colSamples[idx], { ...bounds, padding: 3 });
  });
  sheet.setColumns(colWidths);

  // Data rows
  safeRecords.forEach((record, rIdx) => {
    const excelRow = dataStartRow + rIdx;
    const zebra = rIdx % 2 === 0 ? theme.rowEven : theme.rowOdd;
    const wrappedCells = [];

    EXPORT_COLUMNS.forEach((col, cIdx) => {
      const colNum = cIdx + 1;
      const rawVal = record?.[col.key];

      if (col.key === 'id') {
        sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.boldCenter });
        return;
      }

      if (col.key === 'estado') {
        const pillStyle = getEstadoPillStyle(theme, rawVal) || zebra.center;
        sheet.setCell(excelRow, colNum, rawVal ?? '', { style: pillStyle });
        return;
      }

      if (col.key === 'usuarios') {
        const num = parseOptionalNumber(rawVal);
        if (num !== null) {
          sheet.setCell(excelRow, colNum, num, { style: zebra.number, type: 'n' });
        } else {
          sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.center });
        }
        return;
      }

      if (REPORTES_WRAPPED_KEYS.has(col.key)) {
        const text = rawVal ?? '';
        sheet.setCell(excelRow, colNum, text, { style: zebra.wrap });
        if (text !== '') {
          wrappedCells.push({ text: String(text), width: colWidths[cIdx] });
        }
        return;
      }

      const style = REPORTES_CENTERED_KEYS.has(col.key) ? zebra.center : zebra.left;
      sheet.setCell(excelRow, colNum, rawVal ?? '', { style });
    });

    sheet.setRowHeight(
      excelRow,
      estimateWrappedRowHeight(wrappedCells, { baseHeight: 22, maxHeight: 140 })
    );
  });

  // Totals Footer Row
  const footerRow = dataStartRow + totalCount;
  sheet.setRowHeight(footerRow, 26);
  for (let c = 1; c <= totalCols; c++) {
    if (c === 1) {
      sheet.setCell(footerRow, c, 'TOTALES', { style: theme.footer.left });
    } else if (c === 2) {
      sheet.setCell(footerRow, c, totalCount, {
        style: theme.footer.center,
        formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else if (c === 13) {
      sheet.setCell(footerRow, c, totalUsuarios, {
        style: theme.footer.number,
        formula: hasData ? `SUM(M${dataStartRow}:M${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else {
      sheet.setCell(footerRow, c, '', { style: theme.footer.left });
    }
  }

  sheet.setAutoFilter(headerRow, 1, Math.max(headerRow, dataStartRow + totalCount - 1), totalCols);

  // --- Sheet 2: Resumen ---
  const summarySheet = wb.addSheet('Resumen', {
    tabColor: EXCEL_PALETTE.slate,
    showGridLines: false,
    orientation: 'portrait',
  });

  summarySheet.setRowHeight(1, 32);
  summarySheet.setCell(1, 1, 'NOC WAVE  ·  RESUMEN EJECUTIVO DE INCIDENCIAS', {
    style: theme.bannerTitle,
  });
  summarySheet.merge(1, 1, 1, 5, theme.bannerTitle);

  summarySheet.setRowHeight(2, 20);
  summarySheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  summarySheet.merge(2, 1, 2, 5, theme.bannerSubtitle);
  summarySheet.setRowHeight(3, 10);

  const summaryColSamples = [[], [], [], [], []];

  // Aggregate distributions
  const byEstado = new Map([
    ['INICIO', { count: 0, users: 0 }],
    ['ACTUALIZACION', { count: 0, users: 0 }],
    ['FINALIZACION', { count: 0, users: 0 }],
  ]);
  let otherStatusCount = 0;
  let otherStatusUsers = 0;

  const byFalla = new Map();
  const byEquipo = new Map();
  const byAnalista = new Map();

  for (const r of safeRecords) {
    const usersNum = parseOptionalNumber(r?.usuarios) || 0;
    const est = String(r?.estado || '').trim().toUpperCase();
    if (byEstado.has(est)) {
      const bucket = byEstado.get(est);
      bucket.count++;
      bucket.users += usersNum;
    } else {
      otherStatusCount++;
      otherStatusUsers += usersNum;
    }

    const falla = String(r?.tipoFalla || '').trim() || 'Sin especificar';
    const fallaBucket = byFalla.get(falla) || { count: 0, users: 0 };
    fallaBucket.count++;
    fallaBucket.users += usersNum;
    byFalla.set(falla, fallaBucket);

    const equipo = String(r?.olt || '').trim() || 'Sin especificar';
    const eqBucket = byEquipo.get(equipo) || { count: 0, activos: 0, finalizados: 0, users: 0 };
    eqBucket.count++;
    if (est === 'FINALIZACION') eqBucket.finalizados++;
    else eqBucket.activos++;
    eqBucket.users += usersNum;
    byEquipo.set(equipo, eqBucket);

    const analista = String(r?.analista || '').trim() || 'Sin asignar';
    byAnalista.set(analista, (byAnalista.get(analista) || 0) + 1);
  }

  let nextRow = 4;

  // Section 1: Distribución por Estado
  const estadoKeys = ['INICIO', 'ACTUALIZACION', 'FINALIZACION'];
  const estadoDataStart = nextRow + 2;
  const estadoItems = estadoKeys.map((key) => ({ key, ...byEstado.get(key) }));
  if (otherStatusCount > 0) {
    estadoItems.push({ key: 'Otros', count: otherStatusCount, users: otherStatusUsers });
  }
  const estadoTotalRowNum = estadoDataStart + estadoItems.length;

  nextRow = renderSummarySection(summarySheet, theme, nextRow, {
    title: 'DISTRIBUCIÓN POR ESTADO',
    headers: ['Estado', 'Cantidad', '% del Total', 'Usuarios Afectados'],
    colWidthsTracker: summaryColSamples,
    rows: estadoItems.map((item, idx) => {
      const rNum = estadoDataStart + idx;
      const share = totalCount > 0 ? item.count / totalCount : 0;
      return {
        cells: [
          { value: item.key, style: getEstadoPillStyle(theme, item.key) || theme.rowEven.boldLeft },
          { value: item.count, kind: 'number' },
          {
            value: share,
            kind: 'percent',
            formula: `IF(B$${estadoTotalRowNum}>0,B${rNum}/B$${estadoTotalRowNum},0)`,
          },
          { value: item.users, kind: 'number' },
        ],
      };
    }),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: `SUM(B${estadoDataStart}:B${estadoTotalRowNum - 1})`,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
      {
        value: totalUsuarios,
        kind: 'number',
        formula: `SUM(D${estadoDataStart}:D${estadoTotalRowNum - 1})`,
      },
    ],
  });

  // Section 2: Distribución por Tipo de Falla
  const fallaItems = Array.from(byFalla.entries())
    .map(([name, info]) => ({ name, ...info }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));
  const fallaDataStart = nextRow + 2;
  const fallaTotalRowNum = fallaDataStart + fallaItems.length;

  nextRow = renderSummarySection(summarySheet, theme, nextRow, {
    title: 'DISTRIBUCIÓN POR TIPO DE FALLA',
    headers: ['Tipo de Falla', 'Incidentes', '% del Total', 'Usuarios Afectados'],
    colWidthsTracker: summaryColSamples,
    rows: fallaItems.map((item, idx) => {
      const rNum = fallaDataStart + idx;
      const share = totalCount > 0 ? item.count / totalCount : 0;
      return {
        cells: [
          { value: item.name, kind: 'left' },
          { value: item.count, kind: 'number' },
          {
            value: share,
            kind: 'percent',
            formula: `IF(B$${fallaTotalRowNum}>0,B${rNum}/B$${fallaTotalRowNum},0)`,
          },
          { value: item.users, kind: 'number' },
        ],
      };
    }),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: fallaItems.length ? `SUM(B${fallaDataStart}:B${fallaTotalRowNum - 1})` : undefined,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
      {
        value: totalUsuarios,
        kind: 'number',
        formula: fallaItems.length ? `SUM(D${fallaDataStart}:D${fallaTotalRowNum - 1})` : undefined,
      },
    ],
  });

  // Section 3: Top Equipos / HUB / OLT
  const equipoItems = Array.from(byEquipo.entries())
    .map(([name, info]) => ({ name, ...info }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'))
    .slice(0, 15);
  const eqDataStart = nextRow + 2;
  const eqTotalRowNum = eqDataStart + equipoItems.length;
  const eqSumCount = equipoItems.reduce((acc, i) => acc + i.count, 0);
  const eqSumAct = equipoItems.reduce((acc, i) => acc + i.activos, 0);
  const eqSumFin = equipoItems.reduce((acc, i) => acc + i.finalizados, 0);
  const eqSumUsers = equipoItems.reduce((acc, i) => acc + i.users, 0);

  nextRow = renderSummarySection(summarySheet, theme, nextRow, {
    title: 'TOP EQUIPOS / HUB / OLT AFECTADOS (HASTA 15)',
    headers: ['Equipo / HUB / OLT', 'Incidentes', 'Activos', 'Finalizados', 'Usuarios Afectados'],
    colWidthsTracker: summaryColSamples,
    rows: equipoItems.map((item) => ({
      cells: [
        { value: item.name, kind: 'left' },
        { value: item.count, kind: 'number' },
        { value: item.activos, kind: 'number', style: item.activos > 0 ? theme.countAmber : undefined },
        { value: item.finalizados, kind: 'number', style: item.finalizados > 0 ? theme.countGreen : undefined },
        { value: item.users, kind: 'number' },
      ],
    })),
    totalRow: [
      { value: 'TOTAL TOP', kind: 'left' },
      {
        value: eqSumCount,
        kind: 'number',
        formula: equipoItems.length ? `SUM(B${eqDataStart}:B${eqTotalRowNum - 1})` : undefined,
      },
      {
        value: eqSumAct,
        kind: 'number',
        formula: equipoItems.length ? `SUM(C${eqDataStart}:C${eqTotalRowNum - 1})` : undefined,
      },
      {
        value: eqSumFin,
        kind: 'number',
        formula: equipoItems.length ? `SUM(D${eqDataStart}:D${eqTotalRowNum - 1})` : undefined,
      },
      {
        value: eqSumUsers,
        kind: 'number',
        formula: equipoItems.length ? `SUM(E${eqDataStart}:E${eqTotalRowNum - 1})` : undefined,
      },
    ],
  });

  // Section 4: Actividad por Analista
  const analistaItems = Array.from(byAnalista.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));
  const anaDataStart = nextRow + 2;
  const anaTotalRowNum = anaDataStart + analistaItems.length;

  renderSummarySection(summarySheet, theme, nextRow, {
    title: 'ACTIVIDAD POR ANALISTA',
    headers: ['Analista', 'Registros', '% del Total'],
    colWidthsTracker: summaryColSamples,
    rows: analistaItems.map((item, idx) => {
      const rNum = anaDataStart + idx;
      const share = totalCount > 0 ? item.count / totalCount : 0;
      return {
        cells: [
          { value: item.name, kind: 'left' },
          { value: item.count, kind: 'number' },
          {
            value: share,
            kind: 'percent',
            formula: `IF(B$${anaTotalRowNum}>0,B${rNum}/B$${anaTotalRowNum},0)`,
          },
        ],
      };
    }),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: analistaItems.length ? `SUM(B${anaDataStart}:B${anaTotalRowNum - 1})` : undefined,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
    ],
  });

  summarySheet.setColumns([
    computeColumnWidth(summaryColSamples[0], { min: 26, max: 42, padding: 4 }),
    computeColumnWidth(summaryColSamples[1], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[2], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[3], { min: 18, max: 22, padding: 4 }),
    computeColumnWidth(summaryColSamples[4], { min: 18, max: 22, padding: 4 }),
  ]);

  return wb.toUint8Array();
}

const CIERRES_COL_BOUNDS = {
  id: { min: 14, max: 22 },
  turno: { min: 13, max: 16 },
  fecha: { min: 12, max: 14 },
  fechaIso: { min: 12, max: 14 },
  hora: { min: 11, max: 13 },
  analistaNombre: { min: 16, max: 26 },
  proveedor: { min: 16, max: 30 },
  antenas: { min: 18, max: 32 },
  adicional: { min: 20, max: 36 },
  totalEventos: { min: 14, max: 16 },
  activos: { min: 12, max: 14 },
  finalizados: { min: 13, max: 15 },
  mensajeCompleto: { min: 34, max: 56 },
  createdAt: { min: 20, max: 26 },
};

const CIERRES_CENTERED_KEYS = new Set(['fecha', 'fechaIso', 'hora', 'createdAt']);
const CIERRES_WRAPPED_KEYS = new Set(['proveedor', 'antenas', 'adicional', 'mensajeCompleto']);

/**
 * Builds an executive, multi-sheet styled .xlsx workbook for saved shift closings.
 */
export function buildCierresXlsx(
  cierres = [],
  { month = '', date = '', generatedAt = new Date() } = {}
) {
  const safeCierres = Array.isArray(cierres) ? cierres : [];
  const wb = createWorkbook({
    title: 'NOC Wave - Cierres de Jornada',
    subject: 'Cierres de jornada NOC',
    createdAt: generatedAt,
  });
  const theme = createWorkbookTheme(wb);

  const filterLabel = date
    ? `Fecha específica: ${date}`
    : month
      ? `Mes: ${formatMonthLabel(month)}`
      : 'Todos los cierres guardados';
  const subtitleText = `Filtro: ${filterLabel}  |  Generado: ${formatGeneratedTimestamp(generatedAt)}`;

  // --- Sheet 1: Cierres de Jornada ---
  const sheet = wb.addSheet('Cierres de Jornada', {
    tabColor: EXCEL_PALETTE.navy,
    orientation: 'landscape',
    freezeRows: 7,
    printTitleRows: [7, 7],
  });

  const totalCols = CIERRE_EXPORT_COLUMNS.length;
  sheet.setRowHeight(1, 34);
  sheet.setCell(1, 1, 'NOC WAVE  ·  CIERRES DE JORNADA', { style: theme.bannerTitle });
  sheet.merge(1, 1, 1, totalCols, theme.bannerTitle);

  sheet.setRowHeight(2, 22);
  sheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  sheet.merge(2, 1, 2, totalCols, theme.bannerSubtitle);

  sheet.setRowHeight(3, 8);
  sheet.setRowHeight(6, 8);

  const totalCierres = safeCierres.length;
  let sumTotalEventos = 0;
  let sumActivos = 0;
  let sumFinalizados = 0;
  for (const c of safeCierres) {
    sumTotalEventos += parseOptionalNumber(c?.resumen?.totalEventos) || 0;
    sumActivos += parseOptionalNumber(c?.resumen?.activos) || 0;
    sumFinalizados += parseOptionalNumber(c?.resumen?.finalizados) || 0;
  }

  const dataStartRow = 8;
  const dataEndRow = totalCierres > 0 ? dataStartRow + totalCierres - 1 : dataStartRow;
  const hasData = totalCierres > 0;

  renderKpiStrip(sheet, [
    {
      startCol: 1,
      endCol: 2,
      label: 'TOTAL CIERRES',
      value: totalCierres,
      formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
    {
      startCol: 3,
      endCol: 4,
      label: 'TOTAL EVENTOS',
      value: sumTotalEventos,
      formula: hasData ? `SUM(J${dataStartRow}:J${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
    {
      startCol: 5,
      endCol: 6,
      label: 'EVENTOS ACTIVOS',
      value: sumActivos,
      formula: hasData ? `SUM(K${dataStartRow}:K${dataEndRow})` : undefined,
      styles: theme.kpi.amber,
    },
    {
      startCol: 7,
      endCol: 8,
      label: 'EVENTOS FINALIZADOS',
      value: sumFinalizados,
      formula: hasData ? `SUM(L${dataStartRow}:L${dataEndRow})` : undefined,
      styles: theme.kpi.green,
    },
  ]);

  const headerRow = 7;
  sheet.setRowHeight(headerRow, 30);
  const colSamples = CIERRE_EXPORT_COLUMNS.map((col) => [col.label]);
  CIERRE_EXPORT_COLUMNS.forEach((col, idx) => {
    sheet.setCell(headerRow, idx + 1, col.label, { style: theme.tableHeader });
  });

  safeCierres.forEach((cierre) => {
    CIERRE_EXPORT_COLUMNS.forEach((col, idx) => {
      const val = col.getValue ? col.getValue(cierre) : (cierre?.[col.key] ?? '');
      if (val !== null && val !== undefined && val !== '') {
        colSamples[idx].push(String(val));
      }
    });
  });

  const colWidths = CIERRE_EXPORT_COLUMNS.map((col, idx) => {
    const bounds = CIERRES_COL_BOUNDS[col.key] || { min: 14, max: 32 };
    return computeColumnWidth(colSamples[idx], { ...bounds, padding: 3 });
  });
  sheet.setColumns(colWidths);

  safeCierres.forEach((cierre, rIdx) => {
    const excelRow = dataStartRow + rIdx;
    const zebra = rIdx % 2 === 0 ? theme.rowEven : theme.rowOdd;
    const wrappedCells = [];

    CIERRE_EXPORT_COLUMNS.forEach((col, cIdx) => {
      const colNum = cIdx + 1;
      const rawVal = col.getValue ? col.getValue(cierre) : (cierre?.[col.key] ?? '');

      if (col.key === 'id') {
        sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.boldCenter });
        return;
      }

      if (col.key === 'turno') {
        sheet.setCell(excelRow, colNum, rawVal ?? '', { style: getTurnoPillStyle(theme, rawVal) });
        return;
      }

      if (col.key === 'totalEventos' || col.key === 'activos' || col.key === 'finalizados') {
        const num = parseOptionalNumber(rawVal);
        if (num !== null) {
          let numStyle = zebra.numberCenter;
          if (col.key === 'activos' && num > 0) numStyle = theme.countAmber;
          if (col.key === 'finalizados' && num > 0) numStyle = theme.countGreen;
          sheet.setCell(excelRow, colNum, num, { style: numStyle, type: 'n' });
        } else {
          sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.center });
        }
        return;
      }

      if (CIERRES_WRAPPED_KEYS.has(col.key)) {
        const text = rawVal ?? '';
        sheet.setCell(excelRow, colNum, text, { style: zebra.wrap });
        if (text !== '') {
          wrappedCells.push({ text: String(text), width: colWidths[cIdx] });
        }
        return;
      }

      const style = CIERRES_CENTERED_KEYS.has(col.key) ? zebra.center : zebra.left;
      sheet.setCell(excelRow, colNum, rawVal ?? '', { style });
    });

    sheet.setRowHeight(
      excelRow,
      estimateWrappedRowHeight(wrappedCells, { baseHeight: 24, maxHeight: 180 })
    );
  });

  const footerRow = dataStartRow + totalCierres;
  sheet.setRowHeight(footerRow, 26);
  for (let c = 1; c <= totalCols; c++) {
    if (c === 1) {
      sheet.setCell(footerRow, c, 'TOTALES', { style: theme.footer.left });
    } else if (c === 2) {
      sheet.setCell(footerRow, c, totalCierres, {
        style: theme.footer.center,
        formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else if (c === 10) {
      sheet.setCell(footerRow, c, sumTotalEventos, {
        style: theme.footer.number,
        formula: hasData ? `SUM(J${dataStartRow}:J${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else if (c === 11) {
      sheet.setCell(footerRow, c, sumActivos, {
        style: theme.footer.number,
        formula: hasData ? `SUM(K${dataStartRow}:K${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else if (c === 12) {
      sheet.setCell(footerRow, c, sumFinalizados, {
        style: theme.footer.number,
        formula: hasData ? `SUM(L${dataStartRow}:L${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else {
      sheet.setCell(footerRow, c, '', { style: theme.footer.left });
    }
  }

  sheet.setAutoFilter(headerRow, 1, Math.max(headerRow, dataStartRow + totalCierres - 1), totalCols);

  // --- Sheet 2: Resumen ---
  const summarySheet = wb.addSheet('Resumen', {
    tabColor: EXCEL_PALETTE.slate,
    showGridLines: false,
    orientation: 'portrait',
  });

  summarySheet.setRowHeight(1, 32);
  summarySheet.setCell(1, 1, 'NOC WAVE  ·  RESUMEN DE CIERRES DE JORNADA', {
    style: theme.bannerTitle,
  });
  summarySheet.merge(1, 1, 1, 5, theme.bannerTitle);

  summarySheet.setRowHeight(2, 20);
  summarySheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  summarySheet.merge(2, 1, 2, 5, theme.bannerSubtitle);
  summarySheet.setRowHeight(3, 10);

  const summaryColSamples = [[], [], [], [], []];
  const byTurno = new Map();
  const byAnalista = new Map();

  for (const c of safeCierres) {
    const tEventos = parseOptionalNumber(c?.resumen?.totalEventos) || 0;
    const tActivos = parseOptionalNumber(c?.resumen?.activos) || 0;
    const tFin = parseOptionalNumber(c?.resumen?.finalizados) || 0;

    const turno = String(c?.turno || '').trim() || 'Sin especificar';
    const turnoBucket = byTurno.get(turno) || { cierres: 0, totalEventos: 0, activos: 0, finalizados: 0 };
    turnoBucket.cierres++;
    turnoBucket.totalEventos += tEventos;
    turnoBucket.activos += tActivos;
    turnoBucket.finalizados += tFin;
    byTurno.set(turno, turnoBucket);

    const analista = String(c?.analistaNombre || '').trim() || 'Sin asignar';
    const anaBucket = byAnalista.get(analista) || { cierres: 0, totalEventos: 0, activos: 0, finalizados: 0 };
    anaBucket.cierres++;
    anaBucket.totalEventos += tEventos;
    anaBucket.activos += tActivos;
    anaBucket.finalizados += tFin;
    byAnalista.set(analista, anaBucket);
  }

  let nextRow = 4;
  const turnoItems = Array.from(byTurno.entries()).map(([name, info]) => ({ name, ...info }));
  const turnoDataStart = nextRow + 2;
  const turnoTotalRowNum = turnoDataStart + turnoItems.length;

  nextRow = renderSummarySection(summarySheet, theme, nextRow, {
    title: 'RESUMEN POR TURNO',
    headers: ['Turno', 'Cierres', 'Total Eventos', 'Activos', 'Finalizados'],
    colWidthsTracker: summaryColSamples,
    rows: turnoItems.map((item) => ({
      cells: [
        { value: item.name, style: getTurnoPillStyle(theme, item.name) },
        { value: item.cierres, kind: 'number' },
        { value: item.totalEventos, kind: 'number' },
        { value: item.activos, kind: 'number', style: item.activos > 0 ? theme.countAmber : undefined },
        { value: item.finalizados, kind: 'number', style: item.finalizados > 0 ? theme.countGreen : undefined },
      ],
    })),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCierres,
        kind: 'number',
        formula: turnoItems.length ? `SUM(B${turnoDataStart}:B${turnoTotalRowNum - 1})` : undefined,
      },
      {
        value: sumTotalEventos,
        kind: 'number',
        formula: turnoItems.length ? `SUM(C${turnoDataStart}:C${turnoTotalRowNum - 1})` : undefined,
      },
      {
        value: sumActivos,
        kind: 'number',
        formula: turnoItems.length ? `SUM(D${turnoDataStart}:D${turnoTotalRowNum - 1})` : undefined,
      },
      {
        value: sumFinalizados,
        kind: 'number',
        formula: turnoItems.length ? `SUM(E${turnoDataStart}:E${turnoTotalRowNum - 1})` : undefined,
      },
    ],
  });

  const anaItems = Array.from(byAnalista.entries())
    .map(([name, info]) => ({ name, ...info }))
    .sort((a, b) => b.cierres - a.cierres || a.name.localeCompare(b.name, 'es'));
  const anaDataStart = nextRow + 2;
  const anaTotalRowNum = anaDataStart + anaItems.length;

  renderSummarySection(summarySheet, theme, nextRow, {
    title: 'RESUMEN POR ANALISTA',
    headers: ['Analista', 'Cierres', 'Total Eventos', 'Activos', 'Finalizados'],
    colWidthsTracker: summaryColSamples,
    rows: anaItems.map((item) => ({
      cells: [
        { value: item.name, kind: 'left' },
        { value: item.cierres, kind: 'number' },
        { value: item.totalEventos, kind: 'number' },
        { value: item.activos, kind: 'number', style: item.activos > 0 ? theme.countAmber : undefined },
        { value: item.finalizados, kind: 'number', style: item.finalizados > 0 ? theme.countGreen : undefined },
      ],
    })),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCierres,
        kind: 'number',
        formula: anaItems.length ? `SUM(B${anaDataStart}:B${anaTotalRowNum - 1})` : undefined,
      },
      {
        value: sumTotalEventos,
        kind: 'number',
        formula: anaItems.length ? `SUM(C${anaDataStart}:C${anaTotalRowNum - 1})` : undefined,
      },
      {
        value: sumActivos,
        kind: 'number',
        formula: anaItems.length ? `SUM(D${anaDataStart}:D${anaTotalRowNum - 1})` : undefined,
      },
      {
        value: sumFinalizados,
        kind: 'number',
        formula: anaItems.length ? `SUM(E${anaDataStart}:E${anaTotalRowNum - 1})` : undefined,
      },
    ],
  });

  summarySheet.setColumns([
    computeColumnWidth(summaryColSamples[0], { min: 24, max: 36, padding: 4 }),
    computeColumnWidth(summaryColSamples[1], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[2], { min: 16, max: 20, padding: 4 }),
    computeColumnWidth(summaryColSamples[3], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[4], { min: 15, max: 18, padding: 4 }),
  ]);

  return wb.toUint8Array();
}

function formatOrdenSaeElapsedMinSec(diffSeconds) {
  const safeSec = Number.isFinite(diffSeconds) ? Math.max(0, Math.floor(diffSeconds)) : 0;
  const totalMin = Math.floor(safeSec / 60);
  const secs = safeSec % 60;
  return `${totalMin} min ${secs} seg`;
}

function resolveOrdenSaeElapsedText(order) {
  const seg = parseOptionalNumber(order?.tiempoTranscurridoSeg);
  if (seg !== null) {
    return formatOrdenSaeElapsedMinSec(seg);
  }
  return order?.tiempoTranscurridoTexto ?? '';
}

function isOrdenSaeWithinSla(order) {
  const seg = parseOptionalNumber(order?.tiempoTranscurridoSeg);
  if (seg !== null) {
    return Math.max(0, Math.floor(seg)) <= 900;
  }
  const mins = parseOptionalNumber(order?.tiempoTranscurridoMin);
  if (mins !== null) {
    return mins <= 15;
  }
  return null;
}

export const ORDENES_SAE_EXPORT_COLUMNS = [
  { key: 'nroOrden', label: 'N° Orden' },
  { key: 'nroContrato', label: 'N° Abonado' },
  { key: 'cliente', label: 'Cliente' },
  { key: 'tipoOrden', label: 'Tipo de Orden' },
  { key: 'detalleTipoOrden', label: 'Detalle' },
  { key: 'grupoTrabajo', label: 'Grupo' },
  {
    key: 'ubicacion',
    label: 'Ubicación',
    getValue: (o) => [o?.franquicia, o?.ciudad, o?.sector].filter(Boolean).join(' · '),
  },
  { key: 'analistaNombre', label: 'Analista' },
  { key: 'loginFinalizacion', label: 'Usuario SAE' },
  { key: 'fechaInicio', label: 'Fecha Inicio' },
  { key: 'horaInicio', label: 'Hora Inicio' },
  { key: 'fechaFinalizacion', label: 'Fecha Finalización' },
  { key: 'horaFinalizacion', label: 'Hora Finalización' },
  { key: 'tiempoTranscurridoMin', label: 'Minutos Transcurridos' },
  {
    key: 'tiempoTranscurridoTexto',
    label: 'Tiempo Transcurrido',
    getValue: (o) => resolveOrdenSaeElapsedText(o),
  },
  { key: 'observacion', label: 'Observación' },
  { key: 'comentarioFinalizacion', label: 'Comentario Cierre' },
  { key: 'fechaRegistro', label: 'Fecha Registro' },
];

/**
 * Builds a UTF-8 BOM CSV string for finalized SaePlus orders (Spanish Excel semicolon delimiter).
 */
export function buildOrdenesSaeCsv(orders = [], { delimiter = ';' } = {}) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  const header = ORDENES_SAE_EXPORT_COLUMNS.map((col) => escapeCsvCell(col.label, delimiter)).join(delimiter);
  const lines = safeOrders.map((order) =>
    ORDENES_SAE_EXPORT_COLUMNS.map((col) => {
      const val = col.getValue ? col.getValue(order) : (order?.[col.key] ?? '');
      return escapeCsvCell(val, delimiter);
    }).join(delimiter)
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

/**
 * Serializes finalized SaePlus orders with export metadata to formatted JSON.
 */
export function buildOrdenesSaeJson(
  orders = [],
  { month = null, analista = null, query = null } = {}
) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      month: month || null,
      analista: analista || null,
      query: query || null,
      count: safeOrders.length,
      ordenesSae: safeOrders,
    },
    null,
    2
  );
}

/**
 * Builds a dated/filtered filename for exported SaePlus finalized orders.
 */
export function buildOrdenesSaeExportFilename(extension, { month = '', date = new Date() } = {}) {
  const cleanMonth = String(month ?? '').trim();
  const suffix = /^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)
    ? cleanMonth
    : date.toISOString().slice(0, 10);
  return `ordenes_sae_noc_${suffix}.${extension}`;
}

const ORDENES_SAE_COL_BOUNDS = {
  nroOrden: { min: 12, max: 16 },
  nroContrato: { min: 13, max: 18 },
  cliente: { min: 18, max: 30 },
  tipoOrden: { min: 18, max: 28 },
  detalleTipoOrden: { min: 16, max: 26 },
  grupoTrabajo: { min: 16, max: 24 },
  ubicacion: { min: 22, max: 36 },
  analistaNombre: { min: 18, max: 26 },
  loginFinalizacion: { min: 14, max: 18 },
  fechaInicio: { min: 13, max: 15 },
  horaInicio: { min: 12, max: 14 },
  fechaFinalizacion: { min: 16, max: 18 },
  horaFinalizacion: { min: 15, max: 17 },
  tiempoTranscurridoMin: { min: 14, max: 18 },
  tiempoTranscurridoTexto: { min: 18, max: 22 },
  observacion: { min: 26, max: 48 },
  comentarioFinalizacion: { min: 24, max: 44 },
  fechaRegistro: { min: 18, max: 22 },
};

const ORDENES_SAE_CENTERED_KEYS = new Set([
  'nroOrden',
  'nroContrato',
  'loginFinalizacion',
  'fechaInicio',
  'horaInicio',
  'fechaFinalizacion',
  'horaFinalizacion',
  'tiempoTranscurridoTexto',
  'fechaRegistro',
]);

const ORDENES_SAE_WRAPPED_KEYS = new Set(['observacion', 'comentarioFinalizacion']);

/**
 * Builds an executive, multi-sheet styled .xlsx workbook for finalized SaePlus orders (`ordenes_sae`).
 */
export function buildOrdenesSaeXlsx(
  orders = [],
  { month = '', analistaLabel = '', generatedAt = new Date() } = {}
) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  const wb = createWorkbook({
    title: 'NOC Wave - Historial de Órdenes SAE',
    subject: 'Órdenes técnicas SaePlus finalizadas',
    createdAt: generatedAt,
  });
  const theme = createWorkbookTheme(wb);

  const filterParts = [];
  if (month) filterParts.push(`Mes: ${formatMonthLabel(month)}`);
  if (analistaLabel) filterParts.push(`Analista: ${analistaLabel}`);
  const filterLabel = filterParts.length > 0 ? filterParts.join(' · ') : 'Todas las órdenes finalizadas';
  const subtitleText = `Filtro: ${filterLabel}  |  Generado: ${formatGeneratedTimestamp(generatedAt)}`;

  const sheet = wb.addSheet('Órdenes SAE', {
    tabColor: EXCEL_PALETTE.navy,
    orientation: 'landscape',
    freezeRows: 7,
    printTitleRows: [7, 7],
  });

  const totalCols = ORDENES_SAE_EXPORT_COLUMNS.length;
  sheet.setRowHeight(1, 34);
  sheet.setCell(1, 1, 'NOC WAVE  ·  HISTORIAL DE ÓRDENES SAE FINALIZADAS', {
    style: theme.bannerTitle,
  });
  sheet.merge(1, 1, 1, totalCols, theme.bannerTitle);

  sheet.setRowHeight(2, 22);
  sheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  sheet.merge(2, 1, 2, totalCols, theme.bannerSubtitle);

  sheet.setRowHeight(3, 8);
  sheet.setRowHeight(6, 8);

  const totalOrders = safeOrders.length;
  let minutesSum = 0;
  let minutesCount = 0;
  let withinSla = 0;
  let outsideSla = 0;
  for (const order of safeOrders) {
    const mins = parseOptionalNumber(order?.tiempoTranscurridoMin);
    if (mins !== null) {
      minutesSum += mins;
      minutesCount += 1;
    }
    const slaOk = isOrdenSaeWithinSla(order);
    if (slaOk === true) withinSla += 1;
    else if (slaOk === false) outsideSla += 1;
  }
  const avgMinutes = minutesCount > 0 ? Math.round((minutesSum / minutesCount) * 10) / 10 : 0;

  const dataStartRow = 8;
  const dataEndRow = totalOrders > 0 ? dataStartRow + totalOrders - 1 : dataStartRow;
  const hasData = totalOrders > 0;

  renderKpiStrip(sheet, [
    {
      startCol: 1,
      endCol: 2,
      label: 'TOTAL FINALIZADAS',
      value: totalOrders,
      formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
    {
      startCol: 3,
      endCol: 4,
      label: 'PROMEDIO (MIN)',
      value: avgMinutes,
      formula: hasData ? `IFERROR(AVERAGE(N${dataStartRow}:N${dataEndRow}),0)` : undefined,
      styles: theme.kpi.blue,
    },
    {
      startCol: 5,
      endCol: 6,
      label: 'EN SLA (<= 15 MIN)',
      value: withinSla,
      styles: theme.kpi.green,
    },
    {
      startCol: 7,
      endCol: 8,
      label: 'FUERA DE SLA (> 15 MIN)',
      value: outsideSla,
      styles: theme.kpi.red,
    },
  ]);

  const headerRow = 7;
  sheet.setRowHeight(headerRow, 30);
  const colSamples = ORDENES_SAE_EXPORT_COLUMNS.map((col) => [col.label]);
  ORDENES_SAE_EXPORT_COLUMNS.forEach((col, idx) => {
    sheet.setCell(headerRow, idx + 1, col.label, { style: theme.tableHeader });
  });

  safeOrders.forEach((order) => {
    ORDENES_SAE_EXPORT_COLUMNS.forEach((col, idx) => {
      const val = col.getValue ? col.getValue(order) : (order?.[col.key] ?? '');
      if (val !== null && val !== undefined && val !== '') {
        colSamples[idx].push(String(val));
      }
    });
  });

  const colWidths = ORDENES_SAE_EXPORT_COLUMNS.map((col, idx) => {
    const bounds = ORDENES_SAE_COL_BOUNDS[col.key] || { min: 14, max: 32 };
    return computeColumnWidth(colSamples[idx], { ...bounds, padding: 3 });
  });
  sheet.setColumns(colWidths);

  safeOrders.forEach((order, rIdx) => {
    const excelRow = dataStartRow + rIdx;
    const zebra = rIdx % 2 === 0 ? theme.rowEven : theme.rowOdd;
    const wrappedCells = [];

    ORDENES_SAE_EXPORT_COLUMNS.forEach((col, cIdx) => {
      const colNum = cIdx + 1;
      const rawVal = col.getValue ? col.getValue(order) : (order?.[col.key] ?? '');

      if (col.key === 'nroOrden') {
        sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.boldCenter });
        return;
      }

      if (col.key === 'tiempoTranscurridoMin') {
        const num = parseOptionalNumber(rawVal);
        if (num !== null) {
          const slaOk = isOrdenSaeWithinSla(order);
          const style = slaOk === false ? theme.countRed : theme.countGreen;
          sheet.setCell(excelRow, colNum, num, { style, type: 'n' });
        } else {
          sheet.setCell(excelRow, colNum, '—', { style: zebra.center });
        }
        return;
      }

      if (ORDENES_SAE_WRAPPED_KEYS.has(col.key)) {
        const text = rawVal ?? '';
        sheet.setCell(excelRow, colNum, text, { style: zebra.wrap });
        if (text !== '') {
          wrappedCells.push({ text: String(text), width: colWidths[cIdx] });
        }
        return;
      }

      const style = ORDENES_SAE_CENTERED_KEYS.has(col.key) ? zebra.center : zebra.left;
      sheet.setCell(excelRow, colNum, rawVal ?? '', { style });
    });

    sheet.setRowHeight(
      excelRow,
      estimateWrappedRowHeight(wrappedCells, { baseHeight: 22, maxHeight: 160 })
    );
  });

  const footerRow = dataStartRow + totalOrders;
  sheet.setRowHeight(footerRow, 26);
  for (let c = 1; c <= totalCols; c++) {
    if (c === 1) {
      sheet.setCell(footerRow, c, 'TOTALES', { style: theme.footer.left });
    } else if (c === 2) {
      sheet.setCell(footerRow, c, totalOrders, {
        style: theme.footer.center,
        formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else if (c === 14) {
      sheet.setCell(footerRow, c, avgMinutes, {
        style: theme.footer.number,
        formula: hasData ? `IFERROR(ROUND(AVERAGE(N${dataStartRow}:N${dataEndRow}),1),0)` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else {
      sheet.setCell(footerRow, c, '', { style: theme.footer.left });
    }
  }

  sheet.setAutoFilter(headerRow, 1, Math.max(headerRow, dataStartRow + totalOrders - 1), totalCols);

  // --- Sheet 2: Resumen ---
  const summarySheet = wb.addSheet('Resumen', {
    tabColor: EXCEL_PALETTE.slate,
    showGridLines: false,
    orientation: 'portrait',
  });

  summarySheet.setRowHeight(1, 32);
  summarySheet.setCell(1, 1, 'NOC WAVE  ·  RESUMEN DE ÓRDENES SAE FINALIZADAS', {
    style: theme.bannerTitle,
  });
  summarySheet.merge(1, 1, 1, 5, theme.bannerTitle);

  summarySheet.setRowHeight(2, 20);
  summarySheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  summarySheet.merge(2, 1, 2, 5, theme.bannerSubtitle);
  summarySheet.setRowHeight(3, 10);

  const summaryColSamples = [[], [], [], [], []];
  const byAnalista = new Map();
  const byGrupo = new Map();

  for (const order of safeOrders) {
    const mins = parseOptionalNumber(order?.tiempoTranscurridoMin);
    const slaOk = isOrdenSaeWithinSla(order);
    const inSla = slaOk === true ? 1 : 0;
    const outSla = slaOk === false ? 1 : 0;

    const ana = String(order?.analistaNombre || order?.loginFinalizacion || '').trim() || 'Sin asignar';
    const anaBucket = byAnalista.get(ana) || { count: 0, minsSum: 0, minsCount: 0, inSla: 0, outSla: 0 };
    anaBucket.count += 1;
    anaBucket.inSla += inSla;
    anaBucket.outSla += outSla;
    if (mins !== null) {
      anaBucket.minsSum += mins;
      anaBucket.minsCount += 1;
    }
    byAnalista.set(ana, anaBucket);

    const grp = String(order?.grupoTrabajo || '').trim() || 'Sin asignar';
    const grpBucket = byGrupo.get(grp) || { count: 0, minsSum: 0, minsCount: 0, inSla: 0, outSla: 0 };
    grpBucket.count += 1;
    grpBucket.inSla += inSla;
    grpBucket.outSla += outSla;
    if (mins !== null) {
      grpBucket.minsSum += mins;
      grpBucket.minsCount += 1;
    }
    byGrupo.set(grp, grpBucket);
  }

  const anaItems = Array.from(byAnalista.entries())
    .map(([name, info]) => ({
      name,
      count: info.count,
      avg: info.minsCount > 0 ? Math.round((info.minsSum / info.minsCount) * 10) / 10 : 0,
      inSla: info.inSla,
      outSla: info.outSla,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));

  let nextRow = renderSummarySection(summarySheet, theme, 4, {
    title: 'RESUMEN POR ANALISTA',
    headers: ['Analista', 'Finalizadas', 'Prom. (min)', 'En SLA (<=15m)', 'Fuera SLA (>15m)'],
    colWidthsTracker: summaryColSamples,
    rows: anaItems.map((item) => ({
      cells: [
        { value: item.name, kind: 'left' },
        { value: item.count, kind: 'number' },
        { value: item.avg, kind: 'number' },
        { value: item.inSla, kind: 'number', style: item.inSla > 0 ? theme.countGreen : undefined },
        { value: item.outSla, kind: 'number', style: item.outSla > 0 ? theme.countRed : undefined },
      ],
    })),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      { value: totalOrders, kind: 'number' },
      { value: avgMinutes, kind: 'number' },
      { value: withinSla, kind: 'number' },
      { value: outsideSla, kind: 'number' },
    ],
  });

  const grpItems = Array.from(byGrupo.entries())
    .map(([name, info]) => ({
      name,
      count: info.count,
      avg: info.minsCount > 0 ? Math.round((info.minsSum / info.minsCount) * 10) / 10 : 0,
      inSla: info.inSla,
      outSla: info.outSla,
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));

  renderSummarySection(summarySheet, theme, nextRow, {
    title: 'RESUMEN POR GRUPO DE TRABAJO',
    headers: ['Grupo', 'Finalizadas', 'Prom. (min)', 'En SLA (<=15m)', 'Fuera SLA (>15m)'],
    colWidthsTracker: summaryColSamples,
    rows: grpItems.map((item) => ({
      cells: [
        { value: item.name, kind: 'left' },
        { value: item.count, kind: 'number' },
        { value: item.avg, kind: 'number' },
        { value: item.inSla, kind: 'number', style: item.inSla > 0 ? theme.countGreen : undefined },
        { value: item.outSla, kind: 'number', style: item.outSla > 0 ? theme.countRed : undefined },
      ],
    })),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      { value: totalOrders, kind: 'number' },
      { value: avgMinutes, kind: 'number' },
      { value: withinSla, kind: 'number' },
      { value: outsideSla, kind: 'number' },
    ],
  });

  summarySheet.setColumns([
    computeColumnWidth(summaryColSamples[0], { min: 24, max: 36, padding: 4 }),
    computeColumnWidth(summaryColSamples[1], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[2], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[3], { min: 16, max: 20, padding: 4 }),
    computeColumnWidth(summaryColSamples[4], { min: 16, max: 20, padding: 4 }),
  ]);

  return wb.toUint8Array();
}

const NOTIFICACIONES_CATEGORIA_LABELS = Object.freeze({
  operaciones: 'Operaciones',
  derivacion: 'Derivaciones',
  sae: 'SAE',
  adminolt: 'AdminOLT',
  smartolt: 'SmartOLT',
  registro: 'Registros',
});

const NOTIFICACIONES_DESTINO_LABELS = Object.freeze({
  noc: 'NOC',
  tecnico: 'Operaciones',
});

function formatNotificacionCategoria(cat) {
  const key = String(cat ?? '').trim().toLowerCase();
  if (!key) return 'General';
  return NOTIFICACIONES_CATEGORIA_LABELS[key] || String(cat).trim();
}

function formatNotificacionDestino(dest) {
  const key = String(dest ?? '').trim().toLowerCase();
  if (!key) return '—';
  return NOTIFICACIONES_DESTINO_LABELS[key] || String(dest).trim();
}

function formatNotificacionPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return '';
  }
  if (Object.keys(payload).length === 0) {
    return '';
  }
  let raw = '';
  try {
    raw = JSON.stringify(payload);
  } catch {
    return '';
  }
  if (raw.length > 32000) {
    return `${raw.slice(0, 31999)}…`;
  }
  return raw;
}

export const NOTIFICACIONES_EXPORT_COLUMNS = [
  { key: 'id', label: 'ID' },
  { key: 'createdAt', label: 'Fecha y Hora' },
  {
    key: 'categoria',
    label: 'Categoría',
    getValue: (n) => formatNotificacionCategoria(n?.categoria),
  },
  {
    key: 'destinoRol',
    label: 'Destino',
    getValue: (n) => formatNotificacionDestino(n?.destinoRol),
  },
  { key: 'tipo', label: 'Tipo' },
  { key: 'titulo', label: 'Título' },
  { key: 'mensaje', label: 'Mensaje' },
  {
    key: 'actorNombre',
    label: 'Actor',
    getValue: (n) => String(n?.actorNombre || '').trim() || 'Sistema',
  },
  { key: 'correlativo', label: 'Correlativo' },
  { key: 'derivacionId', label: 'ID Derivación' },
  {
    key: 'payload',
    label: 'Payload JSON',
    getValue: (n) => formatNotificacionPayload(n?.payload),
  },
];

const NOTIFICACIONES_COL_BOUNDS = {
  id: { min: 8, max: 12 },
  createdAt: { min: 19, max: 22 },
  categoria: { min: 14, max: 18 },
  destinoRol: { min: 13, max: 16 },
  tipo: { min: 18, max: 28 },
  titulo: { min: 24, max: 40 },
  mensaje: { min: 28, max: 52 },
  actorNombre: { min: 16, max: 26 },
  correlativo: { min: 13, max: 18 },
  derivacionId: { min: 13, max: 16 },
  payload: { min: 28, max: 54 },
};

const NOTIFICACIONES_CENTERED_KEYS = new Set(['createdAt', 'correlativo']);
const NOTIFICACIONES_WRAPPED_KEYS = new Set(['titulo', 'mensaje', 'payload']);

function getNotificacionCategoriaPillStyle(theme, categoria) {
  const key = String(categoria ?? '').trim().toLowerCase();
  if (key === 'operaciones') return theme.pills.ACTUALIZACION;
  if (key === 'derivacion') return theme.pills.INICIO;
  if (key === 'sae') return theme.pills.FINALIZACION;
  if (key === 'adminolt') return theme.pills.NOCTURNO;
  if (key === 'smartolt') return theme.pills.DIURNO;
  return theme.pills.DEFAULT_PILL;
}

function getNotificacionDestinoPillStyle(theme, destinoRol) {
  const key = String(destinoRol ?? '').trim().toLowerCase();
  if (key === 'noc') return theme.pills.ACTUALIZACION;
  if (key === 'tecnico') return theme.pills.INICIO;
  return null;
}

/**
 * Builds an executive, multi-sheet styled .xlsx workbook for persisted notifications.
 */
export function buildNotificacionesXlsx(
  items = [],
  { month = '', date = '', categoria = '', destino = '', generatedAt = new Date() } = {}
) {
  const safeItems = Array.isArray(items) ? items : [];
  const wb = createWorkbook({
    title: 'NOC Wave - Historial de Notificaciones',
    subject: 'Historial de notificaciones NOC',
    createdAt: generatedAt,
  });
  const theme = createWorkbookTheme(wb);

  const filterParts = [];
  if (date) filterParts.push(`Fecha: ${date}`);
  else if (month) filterParts.push(`Mes: ${formatMonthLabel(month)}`);
  if (categoria) filterParts.push(`Categoría: ${formatNotificacionCategoria(categoria)}`);
  if (destino) filterParts.push(`Destino: ${formatNotificacionDestino(destino)}`);
  const filterLabel = filterParts.length > 0 ? filterParts.join(' · ') : 'Todas las notificaciones';
  const subtitleText = `Filtro: ${filterLabel}  |  Generado: ${formatGeneratedTimestamp(generatedAt)}`;

  // --- Sheet 1: Notificaciones ---
  const sheet = wb.addSheet('Notificaciones', {
    tabColor: EXCEL_PALETTE.navy,
    orientation: 'landscape',
    freezeRows: 7,
    printTitleRows: [7, 7],
  });

  const totalCols = NOTIFICACIONES_EXPORT_COLUMNS.length;
  sheet.setRowHeight(1, 34);
  sheet.setCell(1, 1, 'NOC WAVE  ·  HISTORIAL DE NOTIFICACIONES', {
    style: theme.bannerTitle,
  });
  sheet.merge(1, 1, 1, totalCols, theme.bannerTitle);

  sheet.setRowHeight(2, 22);
  sheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  sheet.merge(2, 1, 2, totalCols, theme.bannerSubtitle);

  sheet.setRowHeight(3, 8);
  sheet.setRowHeight(6, 8);

  const totalCount = safeItems.length;
  let nocCount = 0;
  let operacionesDestCount = 0;
  let withDerivacionCount = 0;
  const distinctCategories = new Set();

  for (const item of safeItems) {
    const destKey = String(item?.destinoRol ?? '').trim().toLowerCase();
    if (destKey === 'noc') nocCount += 1;
    else if (destKey === 'tecnico') operacionesDestCount += 1;

    const derivNum = parseOptionalNumber(item?.derivacionId);
    if (derivNum !== null && derivNum > 0) {
      withDerivacionCount += 1;
    }

    const catLabel = formatNotificacionCategoria(item?.categoria);
    if (catLabel) distinctCategories.add(catLabel);
  }
  const distinctCategoriesCount = distinctCategories.size;

  const dataStartRow = 8;
  const dataEndRow = totalCount > 0 ? dataStartRow + totalCount - 1 : dataStartRow;
  const hasData = totalCount > 0;

  renderKpiStrip(sheet, [
    {
      startCol: 1,
      endCol: 2,
      label: 'TOTAL NOTIFICACIONES',
      value: totalCount,
      formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
      styles: theme.kpi.navy,
    },
    {
      startCol: 3,
      endCol: 4,
      label: 'DESTINO NOC',
      value: nocCount,
      formula: hasData ? `COUNTIF(D${dataStartRow}:D${dataEndRow},"NOC")` : undefined,
      styles: theme.kpi.blue,
    },
    {
      startCol: 5,
      endCol: 6,
      label: 'DESTINO OPERACIONES',
      value: operacionesDestCount,
      formula: hasData ? `COUNTIF(D${dataStartRow}:D${dataEndRow},"Operaciones")` : undefined,
      styles: theme.kpi.amber,
    },
    {
      startCol: 7,
      endCol: 8,
      label: 'CON DERIVACIÓN',
      value: withDerivacionCount,
      formula: hasData ? `COUNT(J${dataStartRow}:J${dataEndRow})` : undefined,
      styles: theme.kpi.green,
    },
    {
      startCol: 9,
      endCol: 11,
      label: 'CATEGORÍAS ACTIVAS',
      value: distinctCategoriesCount,
      styles: theme.kpi.navy,
    },
  ]);

  const headerRow = 7;
  sheet.setRowHeight(headerRow, 30);
  const colSamples = NOTIFICACIONES_EXPORT_COLUMNS.map((col) => [col.label]);
  NOTIFICACIONES_EXPORT_COLUMNS.forEach((col, idx) => {
    sheet.setCell(headerRow, idx + 1, col.label, { style: theme.tableHeader });
  });

  safeItems.forEach((item) => {
    NOTIFICACIONES_EXPORT_COLUMNS.forEach((col, idx) => {
      const val = col.getValue ? col.getValue(item) : (item?.[col.key] ?? '');
      if (val !== null && val !== undefined && val !== '') {
        colSamples[idx].push(String(val));
      }
    });
  });

  const colWidths = NOTIFICACIONES_EXPORT_COLUMNS.map((col, idx) => {
    const bounds = NOTIFICACIONES_COL_BOUNDS[col.key] || { min: 12, max: 36 };
    return computeColumnWidth(colSamples[idx], { ...bounds, padding: 3 });
  });
  sheet.setColumns(colWidths);

  safeItems.forEach((item, rIdx) => {
    const excelRow = dataStartRow + rIdx;
    const zebra = rIdx % 2 === 0 ? theme.rowEven : theme.rowOdd;
    const wrappedCells = [];

    NOTIFICACIONES_EXPORT_COLUMNS.forEach((col, cIdx) => {
      const colNum = cIdx + 1;
      const rawVal = col.getValue ? col.getValue(item) : (item?.[col.key] ?? '');

      if (col.key === 'id') {
        const num = parseOptionalNumber(rawVal);
        if (num !== null) {
          sheet.setCell(excelRow, colNum, num, { style: zebra.boldCenter, type: 'n' });
        } else {
          sheet.setCell(excelRow, colNum, rawVal ?? '', { style: zebra.boldCenter });
        }
        return;
      }

      if (col.key === 'categoria') {
        const pillStyle = getNotificacionCategoriaPillStyle(theme, item?.categoria);
        sheet.setCell(excelRow, colNum, rawVal, { style: pillStyle });
        return;
      }

      if (col.key === 'destinoRol') {
        const pillStyle = getNotificacionDestinoPillStyle(theme, item?.destinoRol) || zebra.center;
        sheet.setCell(excelRow, colNum, rawVal, { style: pillStyle });
        return;
      }

      if (col.key === 'derivacionId') {
        const num = parseOptionalNumber(rawVal);
        if (num !== null && num > 0) {
          sheet.setCell(excelRow, colNum, num, { style: zebra.numberCenter, type: 'n' });
        } else {
          sheet.setCell(excelRow, colNum, '', { style: zebra.center });
        }
        return;
      }

      if (NOTIFICACIONES_WRAPPED_KEYS.has(col.key)) {
        const text = rawVal ?? '';
        sheet.setCell(excelRow, colNum, text, { style: zebra.wrap });
        if (text !== '') {
          wrappedCells.push({ text: String(text), width: colWidths[cIdx] });
        }
        return;
      }

      const style = NOTIFICACIONES_CENTERED_KEYS.has(col.key) ? zebra.center : zebra.left;
      sheet.setCell(excelRow, colNum, rawVal ?? '', { style });
    });

    sheet.setRowHeight(
      excelRow,
      estimateWrappedRowHeight(wrappedCells, { baseHeight: 22, maxHeight: 160 })
    );
  });

  const footerRow = dataStartRow + totalCount;
  sheet.setRowHeight(footerRow, 26);
  for (let c = 1; c <= totalCols; c++) {
    if (c === 1) {
      sheet.setCell(footerRow, c, 'TOTALES', { style: theme.footer.left });
    } else if (c === 2) {
      sheet.setCell(footerRow, c, totalCount, {
        style: theme.footer.center,
        formula: hasData ? `COUNTA(A${dataStartRow}:A${dataEndRow})` : undefined,
        type: hasData ? undefined : 'n',
      });
    } else {
      sheet.setCell(footerRow, c, '', { style: theme.footer.left });
    }
  }

  sheet.setAutoFilter(headerRow, 1, Math.max(headerRow, dataStartRow + totalCount - 1), totalCols);

  // --- Sheet 2: Resumen ---
  const summarySheet = wb.addSheet('Resumen', {
    tabColor: EXCEL_PALETTE.slate,
    showGridLines: false,
    orientation: 'portrait',
  });

  summarySheet.setRowHeight(1, 32);
  summarySheet.setCell(1, 1, 'NOC WAVE  ·  RESUMEN DE NOTIFICACIONES', {
    style: theme.bannerTitle,
  });
  summarySheet.merge(1, 1, 1, 3, theme.bannerTitle);

  summarySheet.setRowHeight(2, 20);
  summarySheet.setCell(2, 1, subtitleText, { style: theme.bannerSubtitle });
  summarySheet.merge(2, 1, 2, 3, theme.bannerSubtitle);
  summarySheet.setRowHeight(3, 10);

  const summaryColSamples = [[], [], []];
  const byCategoria = new Map();
  const byDestino = new Map();
  const byActor = new Map();

  for (const item of safeItems) {
    const catLabel = formatNotificacionCategoria(item?.categoria);
    byCategoria.set(catLabel, (byCategoria.get(catLabel) || 0) + 1);

    const destLabel = formatNotificacionDestino(item?.destinoRol);
    byDestino.set(destLabel, (byDestino.get(destLabel) || 0) + 1);

    const actorLabel = String(item?.actorNombre || '').trim() || 'Sistema';
    byActor.set(actorLabel, (byActor.get(actorLabel) || 0) + 1);
  }

  const toSortedCounts = (map) =>
    Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));

  const buildCountRows = (entries) =>
    entries.map((entry) => ({
      cells: [
        { value: entry.name, kind: 'left' },
        { value: entry.count, kind: 'number' },
        { value: totalCount > 0 ? entry.count / totalCount : 0, kind: 'percent' },
      ],
    }));

  const catEntries = toSortedCounts(byCategoria);
  const catDataStart = 6;
  const catTotalRow = catDataStart + catEntries.length;
  let nextRow = renderSummarySection(summarySheet, theme, 4, {
    title: 'DISTRIBUCIÓN POR CATEGORÍA',
    headers: ['Categoría', 'Cantidad', '% del Total'],
    colWidthsTracker: summaryColSamples,
    rows: buildCountRows(catEntries),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: catEntries.length ? `SUM(B${catDataStart}:B${catTotalRow - 1})` : undefined,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
    ],
  });

  const destEntries = toSortedCounts(byDestino);
  const destDataStart = nextRow + 2;
  const destTotalRow = destDataStart + destEntries.length;
  nextRow = renderSummarySection(summarySheet, theme, nextRow, {
    title: 'DISTRIBUCIÓN POR DESTINO',
    headers: ['Destino', 'Cantidad', '% del Total'],
    colWidthsTracker: summaryColSamples,
    rows: buildCountRows(destEntries),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: destEntries.length ? `SUM(B${destDataStart}:B${destTotalRow - 1})` : undefined,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
    ],
  });

  const actorEntries = toSortedCounts(byActor);
  const actorDataStart = nextRow + 2;
  const actorTotalRow = actorDataStart + actorEntries.length;
  renderSummarySection(summarySheet, theme, nextRow, {
    title: 'ACTIVIDAD POR ACTOR',
    headers: ['Actor', 'Cantidad', '% del Total'],
    colWidthsTracker: summaryColSamples,
    rows: buildCountRows(actorEntries),
    totalRow: [
      { value: 'TOTAL', kind: 'left' },
      {
        value: totalCount,
        kind: 'number',
        formula: actorEntries.length ? `SUM(B${actorDataStart}:B${actorTotalRow - 1})` : undefined,
      },
      { value: totalCount > 0 ? 1 : 0, kind: 'percent' },
    ],
  });

  summarySheet.setColumns([
    computeColumnWidth(summaryColSamples[0], { min: 26, max: 38, padding: 4 }),
    computeColumnWidth(summaryColSamples[1], { min: 14, max: 18, padding: 4 }),
    computeColumnWidth(summaryColSamples[2], { min: 14, max: 18, padding: 4 }),
  ]);

  return wb.toUint8Array();
}

/**
 * Serializes persisted notifications to pretty-printed JSON with export metadata.
 */
export function buildNotificacionesJson(
  items = [],
  { month = null, date = null, categoria = null, exportedAt = new Date().toISOString() } = {}
) {
  const list = Array.isArray(items) ? items : [];
  return JSON.stringify(
    {
      exportedAt,
      month: month || null,
      date: date || null,
      categoria: categoria || null,
      count: list.length,
      notificaciones: list,
    },
    null,
    2
  );
}

/**
 * Generates a filter-aware filename for exported notifications.
 */
export function buildNotificacionesExportFilename(
  extension = 'json',
  { month = '', date = '', categoria = '' } = {}
) {
  const cleanCat = String(categoria ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  const catPart = cleanCat ? `_${cleanCat}` : '';

  const cleanDate = String(date ?? '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(cleanDate)) {
    return `notificaciones_noc${catPart}_${cleanDate}.${extension}`;
  }
  const cleanMonth = String(month ?? '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(cleanMonth)) {
    return `notificaciones_noc${catPart}_${cleanMonth}.${extension}`;
  }
  return `notificaciones_noc${catPart}.${extension}`;
}
