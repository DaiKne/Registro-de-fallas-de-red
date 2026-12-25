import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EXPORT_COLUMNS,
  CIERRE_EXPORT_COLUMNS,
  XLSX_MIME_TYPE,
  sortExportRecordsDescending,
  filterExportRecords,
  escapeCsvCell,
  buildCsv,
  buildJson,
  buildExportFilename,
  buildCierresCsv,
  buildCierresJson,
  buildCierresExportFilename,
  buildReportesXlsx,
  buildCierresXlsx,
  buildNotificacionesJson,
  buildNotificacionesExportFilename,
  NOTIFICACIONES_EXPORT_COLUMNS,
  buildNotificacionesXlsx,
} from '../js/domain/export.js';
import { crc32 } from '../js/domain/xlsx.js';

function readZipEntries(zipBytes) {
  assert.ok(zipBytes instanceof Uint8Array);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map();

  let offset = 0;
  while (offset + 4 <= zipBytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    assert.equal(method, 0);
    const expectedCrc = view.getUint32(offset + 14, true);
    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    assert.equal(compSize, uncompSize);

    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const payload = zipBytes.subarray(dataStart, dataStart + compSize);
    assert.equal(crc32(payload), expectedCrc, `CRC-32 mismatch for ${name}`);

    entries.set(name, decoder.decode(payload));
    offset = dataStart + compSize;
  }

  // Verify central directory + EOCD exist
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  return entries;
}

describe('export domain logic', () => {
  const rows = [
    {
      id: 'EV-I-0000001',
      estado: 'INICIO',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      timestamp: '2026-12-07T08:00:00.000Z',
    },
    {
      id: 'EV-A-0000001',
      estado: 'ACTUALIZACION',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      timestamp: '2026-12-07T09:00:00.000Z',
    },
    {
      id: 'EV-I-0000002',
      estado: 'INICIO',
      tipoFalla: 'Afectación OLT',
      olt: 'OLT6-ZONA1',
      timestamp: '2026-12-07T10:00:00.000Z',
    },
    {
      id: 'EV-F-0000003',
      estado: 'FINALIZACION',
      tipoFalla: 'Problemas en NAP',
      olt: 'OLT1-R3-ZONA1',
      timestamp: '2026-12-07T11:00:00.000Z',
    },
  ];

  const consolidated = [
    {
      id: 'EV-A-0000001',
      estado: 'ACTUALIZACION',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      timestamp: '2026-12-07T09:00:00.000Z',
    },
    {
      id: 'EV-I-0000002',
      estado: 'INICIO',
      tipoFalla: 'Afectación OLT',
      olt: 'OLT6-ZONA1',
      timestamp: '2026-12-07T10:00:00.000Z',
    },
    {
      id: 'EV-F-0000003',
      estado: 'FINALIZACION',
      tipoFalla: 'Problemas en NAP',
      olt: 'OLT1-R3-ZONA1',
      timestamp: '2026-12-07T11:00:00.000Z',
    },
  ];

  it('defines clear Spanish column headers for row 1', () => {
    assert.deepEqual(
      EXPORT_COLUMNS.map((c) => c.label),
      [
        'ID Evento',
        'Estado',
        'Analista',
        'Fecha Inicio',
        'Hora Inicio',
        'Hora Acción',
        'Tipo de Falla',
        'Equipo / HUB / OLT',
        'Tarjeta',
        'PON',
        'Caja NAP',
        'Coordenadas NAP',
        'Usuarios',
        'Ticket',
        'Tiempo Afectación',
        'Observación',
        'Fecha Actualización',
        'Observación Actualización',
        'Acciones',
        'Timestamp',
      ]
    );
  });

  it('sorts export records descending by timestamp and correlativo tie-breaker', () => {
    const sorted = sortExportRecordsDescending([
      { id: 'EV-I-0000001', timestamp: '2026-12-06T10:00:00Z' },
      { id: 'EV-I-0000004', timestamp: '' },
      { id: 'EV-I-0000003', timestamp: '2026-12-07T12:00:00Z' },
      { id: 'EV-I-0000002', timestamp: '2026-12-07T12:00:00Z' },
    ]);

    assert.deepEqual(
      sorted.map((r) => r.id),
      ['EV-I-0000003', 'EV-I-0000002', 'EV-I-0000001', 'EV-I-0000004']
    );
  });

  it('filters export records by scope and status and orders descending', () => {
    const allConsolidated = filterExportRecords({ rows, consolidated, scope: 'consolidated', status: '' });
    assert.deepEqual(
      allConsolidated.map((r) => r.id),
      ['EV-F-0000003', 'EV-I-0000002', 'EV-A-0000001']
    );
    assert.equal(filterExportRecords({ rows, consolidated, scope: 'all', status: '' }).length, 4);

    const activeConsolidated = filterExportRecords({
      rows,
      consolidated,
      scope: 'consolidated',
      status: 'ACTIVOS',
    });
    assert.deepEqual(
      activeConsolidated.map((r) => r.id),
      ['EV-I-0000002', 'EV-A-0000001']
    );
    assert.ok(activeConsolidated.every((r) => r.estado !== 'FINALIZACION'));

    const onlyFinal = filterExportRecords({
      rows,
      consolidated,
      scope: 'all',
      status: 'FINALIZACION',
    });
    assert.equal(onlyFinal.length, 1);
    assert.equal(onlyFinal[0].id, 'EV-F-0000003');
  });

  it('escapes CSV cells with delimiter awareness, quotes, newlines, and nullish values', () => {
    assert.equal(escapeCsvCell(null), '');
    assert.equal(escapeCsvCell(undefined), '');
    assert.equal(escapeCsvCell(0), '0');
    assert.equal(escapeCsvCell('simple'), 'simple');
    assert.equal(escapeCsvCell('a, b'), 'a, b');
    assert.equal(escapeCsvCell('a; b'), '"a; b"');
    assert.equal(escapeCsvCell('a, b', ','), '"a, b"');
    assert.equal(escapeCsvCell('dice "hola"'), '"dice ""hola"""');
    assert.equal(escapeCsvCell('linea1\nlinea2'), '"linea1\nlinea2"');
  });

  it('builds UTF-8 BOM semicolon CSV with row 1 headers and CRLF line endings', () => {
    const csv = buildCsv([
      {
        id: 'EV-I-0000001',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-07',
        hora: '09:00',
        tipoFalla: 'Avería; Fibra',
        olt: 'HUB-CARUPANO',
        observacion: 'Corte "principal"\nen poste',
        fechaActualizacion: '2026-12-07 10:15:00',
        observacionActualizacion: 'Actualización 1',
        usuarios: 15,
      },
    ]);

    assert.ok(csv.startsWith('\uFEFF'));
    const lines = csv.slice(1).split('\r\n');
    assert.equal(lines[0], EXPORT_COLUMNS.map((c) => c.label).join(';'));
    assert.match(csv, /"Avería; Fibra"/);
    assert.match(csv, /"Corte ""principal""\nen poste"/);
    assert.match(csv, /2026-12-07 10:15:00/);
    assert.match(csv, /Actualización 1/);
  });

  it('builds pretty-printed JSON preserving all records in descending order', () => {
    const json = buildJson(consolidated);
    const parsed = JSON.parse(json);
    assert.deepEqual(parsed, consolidated);
  });

  it('builds deterministic export filenames', () => {
    const date = new Date('2026-12-07T14:00:00Z');
    assert.equal(
      buildExportFilename('consolidated', 'csv', date),
      'noc-wave-fallas-consolidado-2026-12-07.csv'
    );
    assert.equal(
      buildExportFilename('all', 'json', date),
      'noc-wave-fallas-historial-2026-12-07.json'
    );
    assert.equal(
      buildExportFilename('consolidated', 'csv', date, '2026-11'),
      'noc-wave-fallas-consolidado-2026-11.csv'
    );
    assert.equal(
      buildExportFilename('all', 'json', date, ''),
      'noc-wave-fallas-historial-2026-12-07.json'
    );
  });

  it('filters export records by month across both consolidated and all scopes', () => {
    const novRow = {
      id: 'EV-I-0000010',
      estado: 'INICIO',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      fecha: '2026-11-18',
      timestamp: '2026-11-18T10:00:00.000Z',
    };
    const decRowTimestampOnly = {
      id: 'EV-I-0000011',
      estado: 'INICIO',
      tipoFalla: 'Afectación OLT',
      olt: 'OLT6-ZONA1',
      timestamp: '2026-12-07T10:00:00.000Z',
    };
    const novFinalRow = {
      id: 'EV-F-0000012',
      estado: 'FINALIZACION',
      tipoFalla: 'Problemas en NAP',
      olt: 'OLT1-R3-ZONA1',
      fecha: '2026-11-25',
      timestamp: '2026-11-25T15:00:00.000Z',
    };

    const allRows = [novRow, decRowTimestampOnly, novFinalRow];
    const novAll = filterExportRecords({
      rows: allRows,
      consolidated: [novRow, decRowTimestampOnly],
      scope: 'all',
      status: '',
      month: '2026-11',
    });
    assert.deepEqual(
      novAll.map((r) => r.id),
      ['EV-F-0000012', 'EV-I-0000010']
    );

    const novActiveConsolidated = filterExportRecords({
      rows: allRows,
      consolidated: [novRow, decRowTimestampOnly, novFinalRow],
      scope: 'consolidated',
      status: 'ACTIVOS',
      month: '2026-11',
    });
    assert.deepEqual(
      novActiveConsolidated.map((r) => r.id),
      ['EV-I-0000010']
    );

    const decFiltered = filterExportRecords({
      rows: allRows,
      consolidated: allRows,
      scope: 'consolidated',
      status: '',
      month: '2026-12',
    });
    assert.deepEqual(
      decFiltered.map((r) => r.id),
      ['EV-I-0000011']
    );
  });

  it('builds UTF-8 BOM semicolon CSV for cierres with nested resumen values', () => {
    assert.deepEqual(
      CIERRE_EXPORT_COLUMNS.map((c) => c.label),
      [
        'ID',
        'Turno',
        'Fecha',
        'Fecha ISO',
        'Hora',
        'Analista',
        'Proveedor',
        'Antenas',
        'Adicional',
        'Total Eventos',
        'Activos',
        'Finalizados',
        'Mensaje Completo',
        'Creado',
      ]
    );

    const csv = buildCierresCsv([
      {
        id: 'cierre-1',
        turno: 'Diurno',
        fecha: '11/12/2026',
        fechaIso: '2026-12-11',
        hora: '18:00:00',
        analistaNombre: 'David Moro',
        proveedor: 'N/D',
        antenas: 'Sin novedad',
        adicional: 'Nota; con punto y coma',
        resumen: { totalEventos: 4, activos: 1, finalizados: 3 },
        mensajeCompleto: 'Linea 1\nLinea "2"',
        createdAt: '2026-12-11T18:00:00.000Z',
      },
    ]);

    assert.ok(csv.startsWith('\uFEFF'));
    const lines = csv.slice(1).split('\r\n');
    assert.equal(lines.length, 2);
    assert.equal(
      lines[0],
      'ID;Turno;Fecha;Fecha ISO;Hora;Analista;Proveedor;Antenas;Adicional;Total Eventos;Activos;Finalizados;Mensaje Completo;Creado'
    );
    assert.equal(
      lines[1],
      'cierre-1;Diurno;11/12/2026;2026-12-11;18:00:00;David Moro;N/D;Sin novedad;"Nota; con punto y coma";4;1;3;"Linea 1\nLinea ""2""";2026-12-11T18:00:00.000Z'
    );
  });

  it('builds cierres JSON payload and filter-aware filenames', () => {
    const jsonText = buildCierresJson(
      [{ id: 'cierre-1', fechaIso: '2026-12-11' }],
      { month: '2026-12', date: '2026-12-11', exportedAt: '2026-12-11T19:00:00.000Z' }
    );
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.exportedAt, '2026-12-11T19:00:00.000Z');
    assert.equal(parsed.month, '2026-12');
    assert.equal(parsed.date, '2026-12-11');
    assert.equal(parsed.count, 1);
    assert.equal(parsed.cierres[0].id, 'cierre-1');

    assert.equal(buildCierresExportFilename('csv'), 'cierres_jornada.csv');
    assert.equal(buildCierresExportFilename('json', { month: '2026-11' }), 'cierres_jornada_2026-11.json');
    assert.equal(
      buildCierresExportFilename('csv', { month: '2026-11', date: '2026-12-11' }),
      'cierres_jornada_2026-12-11.csv'
    );
  });

  it('builds valid multi-sheet OOXML Reportes .xlsx with KPI formulas, semantic styles, escaping, and Resumen sheet', () => {
    assert.equal(
      XLSX_MIME_TYPE,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    const bytes = buildReportesXlsx(
      [
        {
          id: 'EV-I-0000001',
          estado: 'INICIO',
          analista: 'David Moro',
          fecha: '2026-12-07',
          hora: '09:00',
          horaAccion: '09:05',
          tipoFalla: 'Avería & Fibra <script>alert(1)</script>',
          olt: 'HUB-CARUPANO',
          tarjeta: '2',
          pon: '4',
          cajaNap: 'NAP-01',
          coordenadasNap: '10.66,-63.25',
          usuarios: 15,
          ticket: 'TCK-101',
          tiempoAfectacion: '01:30',
          observacion: 'Corte "principal"\u0000\u0007\nen poste largo para probar ajuste de fila',
          fechaActualizacion: '2026-12-07 10:15:00',
          observacionActualizacion: 'Actualización 1',
          acciones: 'Despacho de cuadrilla',
          timestamp: '2026-12-07T09:00:00.000Z',
        },
        {
          id: 'EV-A-0000002',
          estado: 'ACTUALIZACION',
          analista: 'Ana Pérez',
          fecha: '2026-12-07',
          hora: '10:00',
          tipoFalla: 'Afectación OLT',
          olt: 'OLT6-ZONA1',
          usuarios: '25',
          observacion: 'Empalme en progreso',
          timestamp: '2026-12-07T10:00:00.000Z',
        },
        {
          id: 'EV-F-0000003',
          estado: 'FINALIZACION',
          analista: 'David Moro',
          fecha: '2026-12-07',
          hora: '11:00',
          tipoFalla: 'Problemas en NAP',
          olt: 'OLT1-R3-ZONA1',
          usuarios: 10,
          observacion: 'Restablecido',
          timestamp: '2026-12-07T11:00:00.000Z',
        },
      ],
      { scope: 'consolidated', status: '', month: '2026-12', generatedAt: new Date('2026-12-13T12:00:00Z') }
    );

    const entries = readZipEntries(bytes);
    const expectedParts = [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/sharedStrings.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ];
    for (const part of expectedParts) {
      assert.ok(entries.has(part), `Missing OOXML part ${part}`);
    }

    const stylesXml = entries.get('xl/styles.xml');
    assert.match(stylesXml, /<fills count="\d+"><fill><patternFill patternType="none"\/><\/fill><fill><patternFill patternType="gray125"\/><\/fill>/);
    assert.match(stylesXml, /<borders count="\d+"><border><left\/><right\/><top\/><bottom\/><diagonal\/><\/border>/);
    assert.ok(stylesXml.indexOf('<cellStyleXfs') < stylesXml.indexOf('<cellXfs'));
    assert.match(stylesXml, /<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"\/><\/cellStyles>/);
    assert.match(stylesXml, /FFFEF3C7/);
    assert.match(stylesXml, /FFDBEAFE/);
    assert.match(stylesXml, /FFD1FAE5/);

    const sheet1 = entries.get('xl/worksheets/sheet1.xml');
    assert.match(sheet1, /tabSelected="1"/);
    assert.match(sheet1, /ySplit="7"/);
    assert.match(sheet1, /<autoFilter ref="A7:T10"\/>/);
    assert.ok(sheet1.indexOf('<autoFilter') < sheet1.indexOf('<mergeCells'));
    assert.ok(sheet1.indexOf('<mergeCells') < sheet1.indexOf('<pageMargins'));
    assert.ok(sheet1.indexOf('<pageMargins') < sheet1.indexOf('<pageSetup'));
    assert.match(sheet1, /<f>COUNTA\(A8:A10\)<\/f><v>3<\/v>/);
    assert.match(sheet1, /<f>COUNTIF\(B8:B10,&quot;&lt;&gt;FINALIZACION&quot;\)<\/f><v>2<\/v>/);
    assert.match(sheet1, /<f>SUM\(M8:M10\)<\/f><v>50<\/v>/);
    assert.match(sheet1, /<c r="M8" s="\d+"><v>15<\/v><\/c>/);
    assert.match(sheet1, /<c r="M9" s="\d+"><v>25<\/v><\/c>/);

    const sharedStrings = entries.get('xl/sharedStrings.xml');
    assert.match(sharedStrings, /NOC WAVE/);
    assert.match(sharedStrings, /Diciembre 2026/);
    assert.match(sharedStrings, /Avería &amp; Fibra &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(sharedStrings, /\u0000|\u0007/);

    const sheet2 = entries.get('xl/worksheets/sheet2.xml');
    assert.doesNotMatch(sheet2, /tabSelected="1"/);
    assert.match(sheet2, /showGridLines="0"/);
    assert.match(sharedStrings, /DISTRIBUCIÓN POR ESTADO/);
    assert.match(sharedStrings, /DISTRIBUCIÓN POR TIPO DE FALLA/);
    assert.match(sharedStrings, /TOP EQUIPOS \/ HUB \/ OLT AFECTADOS/);
    assert.match(sharedStrings, /ACTIVIDAD POR ANALISTA/);

    const workbookXml = entries.get('xl/workbook.xml');
    assert.match(workbookXml, /name="Reportes"/);
    assert.match(workbookXml, /name="Resumen"/);
    assert.match(workbookXml, /name="_xlnm\.Print_Titles"/);
  });

  it('builds valid Reportes .xlsx cleanly with 0 records without broken formula ranges', () => {
    const bytes = buildReportesXlsx([]);
    const entries = readZipEntries(bytes);
    const sheet1 = entries.get('xl/worksheets/sheet1.xml');
    assert.match(sheet1, /<autoFilter ref="A7:T7"\/>/);
    assert.doesNotMatch(sheet1, /<f>/);
  });

  it('builds valid multi-sheet Cierres .xlsx with turno pills, wrapped messages, and Resumen breakdown', () => {
    const bytes = buildCierresXlsx(
      [
        {
          id: 'cierre-1',
          turno: 'Diurno',
          fecha: '11/12/2026',
          fechaIso: '2026-12-11',
          hora: '18:00:00',
          analistaNombre: 'David Moro',
          proveedor: 'Inter',
          antenas: 'Sin novedad',
          adicional: 'Seguimiento activo',
          resumen: { totalEventos: 5, activos: 2, finalizados: 3 },
          mensajeCompleto: 'CIERRE DE JORNADA\nLinea 2\nLinea 3\nLinea 4',
          createdAt: '2026-12-11T18:00:00.000Z',
        },
        {
          id: 'cierre-2',
          turno: 'Nocturno',
          fecha: '11/12/2026',
          fechaIso: '2026-12-11',
          hora: '23:30:00',
          analistaNombre: 'Ana Pérez',
          proveedor: 'N/D',
          antenas: 'Sin novedad',
          adicional: 'Sin novedad',
          resumen: { totalEventos: 2, activos: 0, finalizados: 2 },
          mensajeCompleto: 'CIERRE NOCTURNO',
          createdAt: '2026-12-11T23:30:00.000Z',
        },
      ],
      { month: '2026-12', date: '2026-12-11' }
    );

    const entries = readZipEntries(bytes);
    const sheet1 = entries.get('xl/worksheets/sheet1.xml');
    assert.match(sheet1, /ySplit="7"/);
    assert.match(sheet1, /<autoFilter ref="A7:N9"\/>/);
    assert.match(sheet1, /<f>COUNTA\(A8:A9\)<\/f><v>2<\/v>/);
    assert.match(sheet1, /<f>SUM\(J8:J9\)<\/f><v>7<\/v>/);
    assert.match(sheet1, /<f>SUM\(K8:K9\)<\/f><v>2<\/v>/);
    assert.match(sheet1, /<f>SUM\(L8:L9\)<\/f><v>5<\/v>/);
    assert.match(sheet1, /<row r="8" ht="\d+(\.\d+)?" customHeight="1">/);

    const stylesXml = entries.get('xl/styles.xml');
    assert.match(stylesXml, /FFE0E7FF/);
    assert.match(stylesXml, /FFFEF3C7/);

    const sharedStrings = entries.get('xl/sharedStrings.xml');
    assert.match(sharedStrings, /NOC WAVE  ·  CIERRES DE JORNADA/);
    assert.match(sharedStrings, /RESUMEN POR TURNO/);
    assert.match(sharedStrings, /RESUMEN POR ANALISTA/);

    const workbookXml = entries.get('xl/workbook.xml');
    assert.match(workbookXml, /name="Cierres de Jornada"/);
    assert.match(workbookXml, /name="Resumen"/);
  });

  it('organizes #pExport cards into a responsive 2-column .export-grid and supports JSON notification export', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(process.cwd(), 'css/components.css'), 'utf8');

    const pExportMatch = html.match(/<section class="page" id="pExport">([\s\S]*?)<\/section>/);
    assert.ok(pExportMatch, 'Expected #pExport section in index.html');
    assert.match(pExportMatch[1], /<div class="export-grid">/);
    assert.equal((pExportMatch[1].match(/class="panel-card panel-card--padded export-card"/g) || []).length, 4);
    assert.match(pExportMatch[1], /id="eNotifMonth"/);
    assert.match(pExportMatch[1], /id="eNotifCategoria"/);
    assert.match(pExportMatch[1], /id="eNotifDate"/);
    assert.match(pExportMatch[1], /id="btnExportNotificacionesExcel"/);
    assert.match(pExportMatch[1], /id="btnExportNotificacionesJson"/);
    assert.match(css, /\.export-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

    const jsonText = buildNotificacionesJson(
      [
        {
          id: 10,
          tipo: 'operaciones_recibida',
          categoria: 'operaciones',
          titulo: 'Operaciones recibió · EV-F-0000001',
          mensaje: 'Técnico A marcó como recibida la orden',
          createdAt: '2026-12-18 13:10:00',
        },
      ],
      {
        month: '2026-12',
        date: '2026-12-18',
        categoria: 'operaciones',
        exportedAt: '2026-12-18T17:15:00.000Z',
      }
    );
    const parsed = JSON.parse(jsonText);
    assert.equal(parsed.exportedAt, '2026-12-18T17:15:00.000Z');
    assert.equal(parsed.month, '2026-12');
    assert.equal(parsed.date, '2026-12-18');
    assert.equal(parsed.categoria, 'operaciones');
    assert.equal(parsed.count, 1);
    assert.equal(parsed.notificaciones[0].tipo, 'operaciones_recibida');

    assert.equal(buildNotificacionesExportFilename('json'), 'notificaciones_noc.json');
    assert.equal(
      buildNotificacionesExportFilename('json', { month: '2026-12', categoria: 'operaciones' }),
      'notificaciones_noc_operaciones_2026-12.json'
    );
    assert.equal(
      buildNotificacionesExportFilename('json', {
        month: '2026-12',
        date: '2026-12-18',
        categoria: 'operaciones',
      }),
      'notificaciones_noc_operaciones_2026-12-18.json'
    );
    assert.equal(
      buildNotificacionesExportFilename('xlsx', {
        month: '2026-12',
        date: '2026-12-18',
        categoria: 'operaciones',
      }),
      'notificaciones_noc_operaciones_2026-12-18.xlsx'
    );
  });

  it('builds valid multi-sheet Notificaciones .xlsx with KPI formulas, pill styles, escaping, and Resumen sheet', () => {
    assert.equal(NOTIFICACIONES_EXPORT_COLUMNS.length, 11);
    const bytes = buildNotificacionesXlsx(
      [
        {
          id: 101,
          createdAt: '2026-12-18 13:10:00',
          categoria: 'operaciones',
          destinoRol: 'noc',
          tipo: 'operaciones_recibida',
          titulo: 'Orden <recibida> & "confirmada"\u0000\u0007',
          mensaje: 'Técnico A marcó como recibida la orden',
          actorNombre: 'Técnico A',
          correlativo: '000012',
          derivacionId: 7,
          payload: { derivacionId: 7, nota: 'OK <test>' },
        },
        {
          id: 102,
          createdAt: '2026-12-18 14:20:00',
          categoria: 'derivacion',
          destinoRol: 'tecnico',
          tipo: 'derivacion_creada',
          titulo: 'Nueva derivación NOC',
          mensaje: 'Atender nodo sur',
          actorNombre: 'David Moro',
          correlativo: '000015',
          derivacionId: 9,
          payload: {},
        },
        {
          id: 103,
          createdAt: '2026-12-18 15:00:00',
          categoria: 'adminolt',
          destinoRol: 'noc',
          tipo: 'adminolt_cambio_estado',
          titulo: 'OLT caida',
          mensaje: 'Sin respuesta SNMP',
          actorNombre: '',
          correlativo: null,
          derivacionId: null,
          payload: { olt: 'OLT-1' },
        },
      ],
      {
        month: '2026-12',
        date: '2026-12-18',
        categoria: 'operaciones',
        destino: 'noc',
        generatedAt: new Date('2026-12-18T17:15:00.000Z'),
      }
    );

    const entries = readZipEntries(bytes);
    const sheet1 = entries.get('xl/worksheets/sheet1.xml');
    assert.ok(sheet1);
    assert.match(sheet1, /tabSelected="1"/);
    assert.match(sheet1, /ySplit="7"/);
    assert.match(sheet1, /<autoFilter ref="A7:K10"\/>/);
    assert.match(sheet1, /<f>COUNTA\(A8:A10\)<\/f><v>3<\/v>/);
    assert.match(sheet1, /<f>COUNTIF\(D8:D10,&quot;NOC&quot;\)<\/f><v>2<\/v>/);
    assert.match(sheet1, /<f>COUNTIF\(D8:D10,&quot;Operaciones&quot;\)<\/f><v>1<\/v>/);
    assert.match(sheet1, /<f>COUNT\(J8:J10\)<\/f><v>2<\/v>/);
    assert.match(sheet1, /<c r="A8" s="\d+"><v>101<\/v><\/c>/);
    assert.match(sheet1, /<c r="J8" s="\d+"><v>7<\/v><\/c>/);

    const sharedStrings = entries.get('xl/sharedStrings.xml');
    assert.match(sharedStrings, /NOC WAVE  ·  HISTORIAL DE NOTIFICACIONES/);
    assert.match(sharedStrings, /Orden &lt;recibida&gt; &amp; &quot;confirmada&quot;/);
    assert.doesNotMatch(sharedStrings, /\u0000|\u0007/);
    assert.match(sharedStrings, /DISTRIBUCIÓN POR CATEGORÍA/);
    assert.match(sharedStrings, /DISTRIBUCIÓN POR DESTINO/);
    assert.match(sharedStrings, /ACTIVIDAD POR ACTOR/);

    const workbookXml = entries.get('xl/workbook.xml');
    assert.match(workbookXml, /name="Notificaciones"/);
    assert.match(workbookXml, /name="Resumen"/);
  });

  it('builds valid Notificaciones .xlsx cleanly with 0 items without formula ranges', () => {
    const bytes = buildNotificacionesXlsx([]);
    const entries = readZipEntries(bytes);
    const sheet1 = entries.get('xl/worksheets/sheet1.xml');
    assert.match(sheet1, /<autoFilter ref="A7:K7"\/>/);
    assert.doesNotMatch(sheet1, /<f>/);
  });
});
