import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordKey,
  normalizeRecord,
  mergeRecords,
  consolidateEvents,
  getNextCorrelativo,
  getStatusClass,
  calculateDuration,
  calculateElapsedSinceStart,
  buildSignature,
  computeEventStats,
  getLocalDateKey,
  isDateGroupExpanded,
  filterTicketEvents,
  prepareTicketEvents,
  getLocalMonthKey,
  extractRecordMonthKey,
  formatMonthLabel,
  getAvailableMonths,
  filterRecordsByMonth,
  getCierreCandidateEvents,
  normalizeTimeString,
  validateRequiredEventFields,
  extractCorrelativo,
  formatEventId,
  validateExistingEventReference,
  reconcileSyncedRows,
  buildActionDate,
  isActionBeforeStart,
  getDefaultObservation,
  isDefaultObservation,
} from '../js/domain/records.js';

describe('records domain logic', () => {
  it('builds a deterministic recordKey preferring positive dbId and falling back to id and timestamp', () => {
    assert.equal(
      recordKey({ dbId: 406, id: 'EV-I-0000001', timestamp: '2026-12-07T09:00:00.000Z' }),
      'db:406'
    );
    assert.equal(
      recordKey({ id: 'EV-I-0000001', timestamp: '2026-12-07T09:00:00.000Z' }),
      'EV-I-0000001|2026-12-07T09:00:00.000Z'
    );
    assert.equal(
      recordKey({ dbId: 0, id: 'EV-I-0000001', timestamp: 't1' }),
      'EV-I-0000001|t1'
    );
    assert.equal(
      recordKey({ dbId: null, id: 'EV-I-0000001', timestamp: 't1' }),
      'EV-I-0000001|t1'
    );
  });

  it('normalizes raw records with defaults, MySQL foreign IDs, and omits origen', () => {
    const normalized = normalizeRecord({
      dbId: 406,
      id: 'EV-I-0000001',
      estado: 'INICIO',
      analistaId: 10,
      tipoFallaId: 4,
      equipoId: 22,
      origen: 'Corte eléctrico Corpoelec',
      usuarios: 0,
    });

    assert.equal(normalized.dbId, 406);
    assert.equal(normalized.analistaId, 10);
    assert.equal(normalized.tipoFallaId, 4);
    assert.equal(normalized.equipoId, 22);
    assert.equal(normalized.id, 'EV-I-0000001');
    assert.equal(normalized.estado, 'INICIO');
    assert.equal(Object.hasOwn(normalized, 'origen'), false);
    assert.equal(normalized.tipoRegistro, 'INICIO');
    assert.equal(normalized.usuarios, 0);
    assert.equal(normalized.observacion, '');
    assert.equal(normalized.acciones, '');
    assert.equal(normalized.fechaActualizacion, '');
    assert.equal(normalized.observacionActualizacion, '');
    assert.equal(normalized.coordenadasNap, '');

    const withNullIds = normalizeRecord({
      dbId: 0,
      id: 'EV-I-0000002',
      analistaId: '',
      tipoFallaId: null,
      equipoId: -1,
    });
    assert.equal(withNullIds.dbId, null);
    assert.equal(withNullIds.analistaId, null);
    assert.equal(withNullIds.tipoFallaId, null);
    assert.equal(withNullIds.equipoId, null);
  });

  it('merges incoming records by recordKey without duplicating existing entries', () => {
    const existing = [
      normalizeRecord({ id: 'EV-I-0000001', timestamp: 't1', observacion: 'old' }),
      normalizeRecord({ id: 'EV-I-0000002', timestamp: 't2', observacion: 'keep' }),
    ];
    const incoming = [
      normalizeRecord({ id: 'EV-I-0000001', timestamp: 't1', observacion: 'updated' }),
      normalizeRecord({ id: 'EV-A-0000001', timestamp: 't3', observacion: 'new' }),
    ];

    const merged = mergeRecords(existing, incoming);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].observacion, 'updated');
    assert.equal(merged[1].observacion, 'keep');
    assert.equal(merged[2].observacion, 'new');
  });

  it('keeps distinct dbId rows with identical id and timestamp when merging', () => {
    const existing = [
      normalizeRecord({ dbId: 388, id: 'EV-I-0000272', timestamp: '2026-12-06T08:50:00-04:00', observacion: 'Original 388' }),
    ];
    const incoming = [
      normalizeRecord({ dbId: 388, id: 'EV-I-0000272', timestamp: '2026-12-06T08:50:00-04:00', observacion: 'Updated 388' }),
      normalizeRecord({ dbId: 389, id: 'EV-I-0000272', timestamp: '2026-12-06T08:50:00-04:00', observacion: 'Duplicate 389' }),
    ];

    const merged = mergeRecords(existing, incoming);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].dbId, 388);
    assert.equal(merged[0].observacion, 'Updated 388');
    assert.equal(merged[1].dbId, 389);
    assert.equal(merged[1].observacion, 'Duplicate 389');
  });

  it('consolidates event lifecycle INICIO -> ACTUALIZACION -> FINALIZACION', () => {
    const rows = [
      normalizeRecord({
        id: 'EV-A-0000005',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        timestamp: '2026-12-07T10:00:00.000Z',
        observacion: 'En revisión',
      }),
      normalizeRecord({
        id: 'EV-I-0000005',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-07',
        hora: '09:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: '2026-12-07T09:00:00.000Z',
        observacion: 'Corte inicial',
      }),
      normalizeRecord({
        id: 'EV-F-0000005',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        timestamp: '2026-12-07T11:30:00.000Z',
        observacion: 'Restablecido',
      }),
    ];

    const consolidated = consolidateEvents(rows);
    assert.equal(consolidated.length, 1);
    const ev = consolidated[0];
    assert.equal(ev.corr, '0000005');
    assert.equal(ev.n, 3);
    assert.equal(ev.estado, 'FINALIZACION');
    assert.equal(ev.tipoFalla, 'Avería de Red');
    assert.equal(ev.olt, 'HUB-CARUPANO');
    assert.equal(ev.dup, false);
    assert.equal(ev.fechaFinal, '2026-12-07');
  });

  it('flags dup when there are multiple INICIO records or duplicate timestamps', () => {
    const multiInicio = consolidateEvents([
      normalizeRecord({ id: 'EV-I-0000001', tipoRegistro: 'INICIO', timestamp: '2026-12-07T08:00:00.000Z' }),
      normalizeRecord({ id: 'EV-I-0000001', tipoRegistro: 'INICIO', timestamp: '2026-12-07T08:05:00.000Z' }),
    ]);
    assert.equal(multiInicio[0].dup, true);

    const dupTimestamp = consolidateEvents([
      normalizeRecord({ id: 'EV-I-0000002', tipoRegistro: 'INICIO', timestamp: '2026-12-07T08:00:00.000Z' }),
      normalizeRecord({ id: 'EV-A-0000002', tipoRegistro: 'ACTUALIZACION', timestamp: '2026-12-07T08:00:00.000Z' }),
    ]);
    assert.equal(dupTimestamp[0].dup, true);
  });

  it('consolidates history ordered by dbId ascending even when rows share identical timestamps', () => {
    const sharedStartTs = '2026-12-06T08:50:00-04:00';
    const sharedEndTs = '2026-12-06T10:29:00-04:00';
    const rows = [
      normalizeRecord({
        dbId: 392,
        id: 'EV-F-0000272',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        fecha: '2026-12-06',
        hora: '08:50',
        horaAccion: '10:29',
        timestamp: sharedEndTs,
        observacion: 'Se restablece servicio en el HUB (392).',
      }),
      normalizeRecord({
        dbId: 389,
        id: 'EV-I-0000272',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-06',
        hora: '08:50',
        timestamp: sharedStartTs,
        observacion: 'Laborando bajo respaldo de batería (389).',
      }),
      normalizeRecord({
        dbId: 391,
        id: 'EV-F-0000272',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        fecha: '2026-12-06',
        hora: '08:50',
        horaAccion: '10:29',
        timestamp: sharedEndTs,
        observacion: 'Se restablece servicio en el HUB (391).',
      }),
      normalizeRecord({
        dbId: 390,
        id: 'EV-A-0000272',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-06',
        hora: '08:50',
        horaAccion: '09:52',
        timestamp: '2026-12-06T09:52:00-04:00',
        observacion: 'Continúa sin servicio eléctrico.',
      }),
      normalizeRecord({
        dbId: 388,
        id: 'EV-I-0000272',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-06',
        hora: '08:50',
        timestamp: sharedStartTs,
        tipoFalla: 'Corte eléctrico Corpoelec',
        olt: 'HUB-VISTA-HERMOSA-CORPOELEC',
        observacion: 'Laborando bajo respaldo de batería (388).',
      }),
    ];

    const consolidated = consolidateEvents(rows);
    assert.equal(consolidated.length, 1);
    const ev = consolidated[0];
    assert.equal(ev.corr, '0000272');
    assert.equal(ev.n, 5);
    assert.equal(ev.dup, true);
    assert.equal(ev.dbId, 392);
    assert.equal(ev.observacion, 'Se restablece servicio en el HUB (392).');
    assert.equal(ev.observacionInicial, 'Laborando bajo respaldo de batería (388).');
    assert.match(ev.observacionActualizacion, /Continúa sin servicio eléctrico\./);
    assert.doesNotMatch(ev.observacionActualizacion, /^\[2026-/);
    assert.equal(ev.tipoFalla, 'Corte eléctrico Corpoelec');
    assert.equal(ev.olt, 'HUB-VISTA-HERMOSA-CORPOELEC');
  });

  it('consolidates tracked updates preserving observacionInicial, observacionActualizacion, and fechaActualizacion', () => {
    const rows = [
      normalizeRecord({
        dbId: 410,
        id: 'EV-I-0000300',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-08',
        hora: '09:00',
        timestamp: '2026-12-08T09:00:00-04:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Fibra cortada en troncal',
      }),
      normalizeRecord({
        dbId: 411,
        id: 'EV-A-0000300',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-08',
        hora: '09:00',
        horaAccion: '10:30',
        fechaActualizacion: '2026-12-08 10:30:00',
        timestamp: '2026-12-08T10:30:00-04:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Fibra cortada en troncal',
        observacionActualizacion: 'Cuadrilla en sitio',
      }),
      normalizeRecord({
        dbId: 412,
        id: 'EV-A-0000300',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-08',
        hora: '09:00',
        horaAccion: '11:45',
        fechaActualizacion: '2026-12-08 11:45:00',
        timestamp: '2026-12-08T11:45:00-04:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Fibra cortada en troncal',
        observacionActualizacion: 'Cuadrilla en sitio\n\nEmpalme en curso',
      }),
    ];

    const consolidated = consolidateEvents(rows);
    assert.equal(consolidated.length, 1);
    const ev = consolidated[0];
    assert.equal(ev.observacionInicial, 'Fibra cortada en troncal');
    assert.equal(ev.observacion, 'Fibra cortada en troncal');
    assert.equal(ev.fechaActualizacion, '2026-12-08 11:45:00');
    assert.equal(ev.observacionActualizacion, 'Cuadrilla en sitio\n\nEmpalme en curso');
    assert.equal(ev.ultimaObservacionActualizacion, 'Empalme en curso');
  });

  it('extracts ultimaObservacionActualizacion accurately for multi-paragraph updates, repeated text, legacy events, and INICIO-only events', () => {
    const multiParagraph = consolidateEvents([
      normalizeRecord({
        dbId: 500,
        id: 'EV-I-0000500',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-08',
        hora: '08:00',
        timestamp: '2026-12-08T08:00:00-04:00',
        observacion: 'Corte inicial',
      }),
      normalizeRecord({
        dbId: 501,
        id: 'EV-A-0000500',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-08',
        hora: '08:00',
        timestamp: '2026-12-08T09:00:00-04:00',
        observacion: 'Corte inicial',
        observacionActualizacion: 'Primera nota',
      }),
      normalizeRecord({
        dbId: 502,
        id: 'EV-A-0000500',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-08',
        hora: '08:00',
        timestamp: '2026-12-08T10:00:00-04:00',
        observacion: 'Corte inicial',
        observacionActualizacion: 'Primera nota\n\nSegunda nota parte 1\n\nSegunda nota parte 2',
      }),
    ]);
    assert.equal(
      multiParagraph[0].ultimaObservacionActualizacion,
      'Segunda nota parte 1\n\nSegunda nota parte 2'
    );

    const repeatedDefault = consolidateEvents([
      normalizeRecord({
        dbId: 510,
        id: 'EV-I-0000510',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        timestamp: '2026-12-08T08:00:00-04:00',
        observacion: 'Se presenta afectación eléctrica en el HUB',
      }),
      normalizeRecord({
        dbId: 511,
        id: 'EV-A-0000510',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        timestamp: '2026-12-08T09:00:00-04:00',
        observacion: 'Se presenta afectación eléctrica en el HUB',
        observacionActualizacion: 'Continúa la afectación eléctrica en el HUB',
      }),
      normalizeRecord({
        dbId: 512,
        id: 'EV-A-0000510',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        timestamp: '2026-12-08T10:00:00-04:00',
        observacion: 'Se presenta afectación eléctrica en el HUB',
        observacionActualizacion:
          'Continúa la afectación eléctrica en el HUB\n\nContinúa la afectación eléctrica en el HUB',
      }),
    ]);
    assert.equal(
      repeatedDefault[0].ultimaObservacionActualizacion,
      'Continúa la afectación eléctrica en el HUB'
    );

    const legacy = consolidateEvents([
      normalizeRecord({
        dbId: 520,
        id: 'EV-I-0000520',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        timestamp: '2026-12-08T08:00:00-04:00',
        observacion: 'Inicio legacy',
      }),
      normalizeRecord({
        dbId: 521,
        id: 'EV-A-0000520',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        timestamp: '2026-12-08T09:00:00-04:00',
        observacion: 'Actualización 1 legacy',
      }),
      normalizeRecord({
        dbId: 522,
        id: 'EV-A-0000520',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        timestamp: '2026-12-08T10:00:00-04:00',
        observacion: 'Actualización 2 legacy',
      }),
    ]);
    assert.equal(legacy[0].ultimaObservacionActualizacion, 'Actualización 2 legacy');

    const inicioOnly = consolidateEvents([
      normalizeRecord({
        dbId: 530,
        id: 'EV-I-0000530',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        timestamp: '2026-12-08T08:00:00-04:00',
        observacion: 'Solo inicio',
      }),
    ]);
    assert.equal(inicioOnly[0].ultimaObservacionActualizacion, '');
  });

  it('calculates next correlativo safely ignoring malformed ids', () => {
    assert.equal(getNextCorrelativo([]), '0000001');
    const rows = [
      { id: 'EV-I-0000009' },
      { id: 'MALFORMED' },
      { id: 'EV-F-0000041' },
      { id: 'EV-I-abc' },
    ];
    assert.equal(getNextCorrelativo(rows), '0000042');
  });

  it('maps status to CSS class', () => {
    assert.equal(getStatusClass('INICIO'), 'inicio');
    assert.equal(getStatusClass('ACTUALIZACION'), 'actualizacion');
    assert.equal(getStatusClass('FINALIZACION'), 'finalizacion');
  });

  it('calculates duration within same day and across midnight', () => {
    assert.equal(calculateDuration('2026-12-07', '09:00', '10:30'), '1 hora(s) 30 minuto(s)');
    assert.equal(calculateDuration('2026-12-07', '09:00', '11:00'), '2 hora(s)');
    assert.equal(calculateDuration('2026-12-07', '23:30', '00:15'), '45 minuto(s)');
    assert.equal(calculateDuration('', '09:00', '10:00'), '');
    assert.equal(calculateDuration('2026-12-07', '', '10:00'), '');
  });

  it('calculates elapsed duration since start without negative values', () => {
    const now = new Date('2026-12-07T11:15:00');
    assert.equal(calculateElapsedSinceStart('2026-12-07', '09:00', now), '2 h 15 min');
    assert.equal(calculateElapsedSinceStart('2026-12-07', '11:05', now), '10 min');
    assert.equal(calculateElapsedSinceStart('2026-12-07', '12:00', now), '0 min');
    assert.equal(calculateElapsedSinceStart('invalid', 'bad', now), '0 min');
  });

  it('builds a state signature from row count, last dbId, and last timestamp', () => {
    assert.equal(buildSignature([]), '0||');
    assert.equal(
      buildSignature([{ timestamp: 't1' }, { timestamp: 't2' }]),
      '2||t2'
    );
    assert.equal(
      buildSignature([
        { dbId: 388, timestamp: 't1' },
        { dbId: 389, timestamp: 't1' },
      ]),
      '2|389|t1'
    );
    assert.notEqual(
      buildSignature([{ dbId: 388, timestamp: 't1' }]),
      buildSignature([{ dbId: 389, timestamp: 't1' }])
    );
  });

  it('computes event KPI stats accurately including today finalized count', () => {
    const now = new Date('2026-12-07T10:00:00');
    const consolidated = [
      { estado: 'INICIO', fechaFinal: '' },
      { estado: 'ACTUALIZACION', fechaFinal: '' },
      { estado: 'FINALIZACION', fechaFinal: '2026-12-07' },
      { estado: 'FINALIZACION', fechaFinal: '2026-12-06' },
    ];
    const stats = computeEventStats(consolidated, now);
    assert.deepEqual(stats, {
      total: 4,
      active: 2,
      inicio: 1,
      actualizacion: 1,
      seguimiento: 1,
      finalizacion: 2,
      finalizadosHoy: 1,
    });
  });

  it('formats local YYYY-MM-DD key and collapses non-today date groups by default', () => {
    const today = getLocalDateKey(new Date('2026-12-07T10:00:00'));
    assert.equal(today, '2026-12-07');

    const openDates = new Set(['2026-12-05']);
    const closedDates = new Set();

    assert.equal(isDateGroupExpanded('2026-12-07', { today, openDates, closedDates }), true);
    assert.equal(isDateGroupExpanded('2026-12-06', { today, openDates, closedDates }), false);
    assert.equal(isDateGroupExpanded('2026-12-05', { today, openDates, closedDates }), true);

    closedDates.add('2026-12-07');
    assert.equal(isDateGroupExpanded('2026-12-07', { today, openDates, closedDates }), false);
  });

  it('filters ticket events case-insensitively across id, tipoFalla, olt, ticket, estado, fecha, and observacion', () => {
    const events = [
      {
        id: 'EV-I-0000010',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        ticket: 'TK-100',
        estado: 'INICIO',
        fecha: '2026-12-07',
        observacion: 'Fibra cortada',
      },
      {
        id: 'EV-A-0000011',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        ticket: 'TK-205',
        estado: 'ACTUALIZACION',
        fecha: '2026-12-06',
        observacion: 'Revisión de energía',
      },
    ];

    assert.equal(filterTicketEvents(events, '   ').length, 2);
    assert.deepEqual(
      filterTicketEvents(events, 'carupano').map((e) => e.id),
      ['EV-I-0000010']
    );
    assert.deepEqual(
      filterTicketEvents(events, 'tk-205').map((e) => e.id),
      ['EV-A-0000011']
    );
    assert.deepEqual(
      filterTicketEvents(events, '0000011').map((e) => e.id),
      ['EV-A-0000011']
    );
    assert.deepEqual(
      filterTicketEvents(
        [
          {
            id: 'EV-A-0000012',
            observacionInicial: 'Inicio corte',
            observacionActualizacion: 'Empalme completado',
          },
        ],
        'empalme'
      ).map((e) => e.id),
      ['EV-A-0000012']
    );
    assert.deepEqual(filterTicketEvents(events, 'inexistente'), []);
  });

  it('sorts ticket events newest-first and filters by status, period, and query', () => {
    const now = new Date('2026-12-07T12:00:00');
    const events = [
      {
        id: 'EV-I-0000001',
        corr: '0000001',
        estado: 'FINALIZACION',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        timestamp: '2026-11-20T10:00:00',
      },
      {
        id: 'EV-I-0000002',
        corr: '0000002',
        estado: 'INICIO',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        timestamp: '2026-12-05T08:00:00',
      },
      {
        id: 'EV-A-0000003',
        corr: '0000003',
        estado: 'ACTUALIZACION',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-BLUESKY',
        timestamp: '2026-12-07T09:30:00',
      },
    ];

    const allSorted = prepareTicketEvents(events, { nowDate: now });
    assert.deepEqual(
      allSorted.map((e) => e.id),
      ['EV-A-0000003', 'EV-I-0000002', 'EV-I-0000001']
    );

    const active = prepareTicketEvents(events, { status: 'ACTIVOS', nowDate: now });
    assert.deepEqual(
      active.map((e) => e.id),
      ['EV-A-0000003', 'EV-I-0000002']
    );

    const todayOnly = prepareTicketEvents(events, { period: 'today', nowDate: now });
    assert.deepEqual(
      todayOnly.map((e) => e.id),
      ['EV-A-0000003']
    );

    const last7d = prepareTicketEvents(events, { period: '7d', nowDate: now });
    assert.deepEqual(
      last7d.map((e) => e.id),
      ['EV-A-0000003', 'EV-I-0000002']
    );

    const novByPeriod = prepareTicketEvents(events, { period: '2026-11', nowDate: now });
    assert.deepEqual(
      novByPeriod.map((e) => e.id),
      ['EV-I-0000001']
    );

    const queried = prepareTicketEvents(events, { query: 'bluesky', status: 'ACTUALIZACION', nowDate: now });
    assert.deepEqual(
      queried.map((e) => e.id),
      ['EV-A-0000003']
    );
  });

  it('collects active events and all events created, updated, or finalized today for cierre', () => {
    const now = new Date('2026-12-07T18:00:00');
    const rows = [
      // 1. Active from a previous day (no rows today)
      normalizeRecord({
        id: 'EV-I-0000001',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-05',
        hora: '14:00',
        timestamp: '2026-12-05T14:00:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
      }),
      // 2. Started yesterday, finalized today
      normalizeRecord({
        id: 'EV-I-0000002',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-06',
        hora: '20:00',
        timestamp: '2026-12-06T20:00:00',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
      }),
      normalizeRecord({
        id: 'EV-F-0000002',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        fecha: '2026-12-06',
        hora: '20:00',
        horaAccion: '09:15',
        timestamp: '2026-12-07T09:15:00',
      }),
      // 3. Created and finalized today
      normalizeRecord({
        id: 'EV-I-0000003',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-07',
        hora: '10:00',
        timestamp: '2026-12-07T10:00:00',
        tipoFalla: 'Problemas en NAP',
        olt: 'HUB-VILLA-ROSA',
      }),
      normalizeRecord({
        id: 'EV-F-0000003',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        fecha: '2026-12-07',
        hora: '10:00',
        horaAccion: '12:30',
        timestamp: '2026-12-07T12:30:00',
      }),
      // 4. Started yesterday, updated today (still active)
      normalizeRecord({
        id: 'EV-I-0000004',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-06',
        hora: '22:00',
        timestamp: '2026-12-06T22:00:00',
        tipoFalla: 'LOS Total-OLT',
        olt: 'HUB-BLUESKY',
      }),
      normalizeRecord({
        id: 'EV-A-0000004',
        estado: 'ACTUALIZACION',
        tipoRegistro: 'ACTUALIZACION',
        fecha: '2026-12-06',
        hora: '22:00',
        horaAccion: '15:00',
        timestamp: '2026-12-07T15:00:00',
      }),
      // 5. Created today (still active)
      normalizeRecord({
        id: 'EV-I-0000005',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-07',
        hora: '16:45',
        timestamp: '2026-12-07T16:45:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-ATAMO-ARISMENDI',
      }),
      // 6. Finalized on a previous day with no activity today (must be excluded)
      normalizeRecord({
        id: 'EV-I-0000006',
        estado: 'INICIO',
        tipoRegistro: 'INICIO',
        fecha: '2026-12-05',
        hora: '08:00',
        timestamp: '2026-12-05T08:00:00',
        tipoFalla: 'Mtto. de Red óptica',
        olt: 'OLT1-R3-ZONA1',
      }),
      normalizeRecord({
        id: 'EV-F-0000006',
        estado: 'FINALIZACION',
        tipoRegistro: 'FINALIZACION',
        fecha: '2026-12-05',
        hora: '08:00',
        horaAccion: '19:00',
        timestamp: '2026-12-05T19:00:00',
      }),
    ];

    const candidates = getCierreCandidateEvents({ rows, nowDate: now });
    assert.deepEqual(
      candidates.map((ev) => ev.corr),
      ['0000005', '0000004', '0000001', '0000003', '0000002']
    );

    // Fallback when consolidated has fechaFinal === today without timestamp
    const fallbackCandidates = getCierreCandidateEvents({
      consolidated: [
        {
          id: 'EV-F-0000009',
          corr: '0000009',
          estado: 'FINALIZACION',
          fechaFinal: '2026-12-07',
        },
        {
          id: 'EV-F-0000008',
          corr: '0000008',
          estado: 'FINALIZACION',
          fechaFinal: '2026-12-06',
        },
      ],
      nowDate: now,
    });
    assert.deepEqual(
      fallbackCandidates.map((ev) => ev.corr),
      ['0000009']
    );
  });

  it('normalizes single-digit and seconds-suffixed H:MM times to HH:MM', () => {
    assert.equal(normalizeTimeString('9:53'), '09:53');
    assert.equal(normalizeTimeString('8:00:00'), '08:00');
    assert.equal(normalizeTimeString('14:22'), '14:22');
    assert.equal(normalizeTimeString(''), '');

    const rec = normalizeRecord({
      id: 'EV-I-0000001',
      hora: '9:19',
      horaAccion: '8:05',
    });
    assert.equal(rec.hora, '09:19');
    assert.equal(rec.horaAccion, '08:05');

    assert.equal(
      calculateDuration('2026-12-07', '9:00', '10:30'),
      '1 hora(s) 30 minuto(s)'
    );
    assert.equal(
      calculateElapsedSinceStart('2026-12-07', '9:00', new Date('2026-12-07T11:15:00')),
      '2 h 15 min'
    );
  });

  it('validates required event fields and allows optional fields to be omitted', () => {
    const validResult = validateRequiredEventFields({
      estado: 'INICIO',
      fecha: '2026-12-07',
      hora: '15:30',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-BLUESKY',
      observacion: 'Caída de enlace principal',
    });
    assert.deepEqual(validResult, { valid: true, missing: [], message: '' });

    const singleMissing = validateRequiredEventFields({
      estado: 'INICIO',
      fecha: '2026-12-07',
      hora: '15:30',
      tipoFalla: '',
      olt: 'HUB-BLUESKY',
      observacion: 'Detalle',
    });
    assert.equal(singleMissing.valid, false);
    assert.deepEqual(singleMissing.missing, [{ field: 'tipoFalla', label: 'Tipo de falla' }]);
    assert.equal(singleMissing.message, 'Falta completar: Tipo de falla');

    const allMissing = validateRequiredEventFields({
      estado: '',
      fecha: '   ',
      hora: '',
      tipoFalla: '',
      olt: '',
      observacion: '  \n ',
    });
    assert.equal(allMissing.valid, false);
    assert.deepEqual(
      allMissing.missing.map((m) => m.field),
      ['estado', 'fecha', 'hora', 'tipoFalla', 'olt', 'observacion']
    );
    assert.equal(
      allMissing.message,
      'Completa los campos obligatorios: Estado del evento, Fecha de inicio, Hora de inicio, Tipo de falla, HUB / OLT, Observación'
    );
  });

  it('extracts and zero-pads positive correlativo numbers and rejects invalid IDs', () => {
    assert.equal(extractCorrelativo('EV-I-0000277'), '0000277');
    assert.equal(extractCorrelativo('ev-a-277'), '0000277');
    assert.equal(extractCorrelativo('0000277'), '0000277');
    assert.equal(extractCorrelativo('277'), '0000277');
    assert.equal(extractCorrelativo(''), '');
    assert.equal(extractCorrelativo('0'), '');
    assert.equal(extractCorrelativo('-5'), '');
    assert.equal(extractCorrelativo('EV-I-0000000'), '');
    assert.equal(extractCorrelativo('EV-I-abc'), '');
    assert.equal(extractCorrelativo('INVALID'), '');
  });

  it('formats event IDs with the prefix matching estado', () => {
    assert.equal(formatEventId('INICIO', '277'), 'EV-I-0000277');
    assert.equal(formatEventId('ACTUALIZACION', '0000277'), 'EV-A-0000277');
    assert.equal(formatEventId('FINALIZACION', '277'), 'EV-F-0000277');
    assert.equal(formatEventId('FINALIZACION', 'invalid'), '');
  });

  it('validates existing event references against consolidated events', () => {
    const consolidated = [
      { id: 'EV-I-0000275', corr: '0000275', olt: 'Nodo Pinamar', tipoFalla: 'Falla de energía en sectorial (RF)' },
    ];

    assert.deepEqual(
      validateExistingEventReference({ estado: 'INICIO', rawId: '', consolidated }),
      { valid: true, mode: 'new', corr: '', base: null, message: '' }
    );
    assert.deepEqual(
      validateExistingEventReference({ estado: 'FINALIZACION', rawId: '   ', consolidated }),
      { valid: true, mode: 'new', corr: '', base: null, message: '' }
    );

    const invalidFmt = validateExistingEventReference({
      estado: 'ACTUALIZACION',
      rawId: 'EV-I-abc',
      consolidated,
    });
    assert.equal(invalidFmt.valid, false);
    assert.equal(invalidFmt.mode, 'invalid');

    const notFound = validateExistingEventReference({
      estado: 'FINALIZACION',
      rawId: 'EV-I-0000999',
      consolidated,
    });
    assert.equal(notFound.valid, false);
    assert.equal(notFound.mode, 'not_found');
    assert.equal(notFound.corr, '0000999');

    const found = validateExistingEventReference({
      estado: 'ACTUALIZACION',
      rawId: 'ev-i-275',
      consolidated,
    });
    assert.equal(found.valid, true);
    assert.equal(found.mode, 'existing');
    assert.equal(found.corr, '0000275');
    assert.equal(found.base.olt, 'Nodo Pinamar');
  });

  it('reconciles synced rows dropping reassigned phantoms and expired pending rows', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
    const phantomTs = '2026-12-08T11:59:30.000Z';
    const freshPendingTs = '2026-12-08T11:59:40.000Z';
    const expiredPendingTs = '2026-12-08T11:55:00.000Z';

    const existingRows = [
      normalizeRecord({ id: 'EV-I-0000277', estado: 'INICIO', timestamp: phantomTs, olt: 'Nodo A' }),
      normalizeRecord({ id: 'EV-I-0000279', estado: 'INICIO', timestamp: freshPendingTs, olt: 'Nodo B' }),
      normalizeRecord({ id: 'EV-I-0000280', estado: 'INICIO', timestamp: expiredPendingTs, olt: 'Nodo C' }),
      normalizeRecord({ id: 'EV-I-0000275', estado: 'INICIO', timestamp: '2026-12-08T10:00:00.000Z', olt: 'Nodo Old' }),
    ];

    const incomingRows = [
      normalizeRecord({ id: 'EV-I-0000277', estado: 'INICIO', timestamp: '2026-12-08T11:50:00.000Z', olt: 'Real 277' }),
      normalizeRecord({ id: 'EV-I-0000278', estado: 'INICIO', timestamp: phantomTs, olt: 'Nodo A' }),
    ];

    const pendingKeys = new Set([
      `EV-I-0000277|${phantomTs}`,
      `EV-I-0000279|${freshPendingTs}`,
      `EV-I-0000280|${expiredPendingTs}`,
    ]);

    const { rows, remainingPendingKeys } = reconcileSyncedRows(existingRows, incomingRows, {
      pendingKeys,
      maxPendingAgeMs: 120000,
      nowMs,
    });

    assert.deepEqual(
      rows.map((r) => `${r.id}:${r.olt}`),
      [
        'EV-I-0000277:Real 277',
        'EV-I-0000278:Nodo A',
        'EV-I-0000279:Nodo B',
      ]
    );
    assert.deepEqual(Array.from(remainingPendingKeys), [`EV-I-0000279|${freshPendingTs}`]);
  });

  it('builds validated local actionDate preserving fallback seconds and milliseconds', () => {
    const fallback = new Date(2026, 11, 8, 10, 0, 42, 321);
    const d1 = buildActionDate('2026-12-08', '14:30', fallback);
    assert.ok(d1 instanceof Date);
    assert.equal(d1.getFullYear(), 2026);
    assert.equal(d1.getMonth(), 11);
    assert.equal(d1.getDate(), 8);
    assert.equal(d1.getHours(), 14);
    assert.equal(d1.getMinutes(), 30);
    assert.equal(d1.getSeconds(), 42);
    assert.equal(d1.getMilliseconds(), 321);

    const d2 = buildActionDate('2026-12-08', '9:05', fallback);
    assert.equal(d2.getHours(), 9);
    assert.equal(d2.getMinutes(), 5);

    assert.equal(buildActionDate('', '14:30', fallback), null);
    assert.equal(buildActionDate('2026-12-08', '', fallback), null);
    assert.equal(buildActionDate('2026-02-31', '14:30', fallback), null);
    assert.equal(buildActionDate('2026-12-08', '25:00', fallback), null);
  });

  it('detects when an actionDate is earlier than the event start date and time', () => {
    const before = new Date(2026, 11, 7, 8, 59, 0, 0);
    const equal = new Date(2026, 11, 7, 9, 0, 0, 0);
    const after = new Date(2026, 11, 8, 9, 0, 0, 0);

    assert.equal(isActionBeforeStart('2026-12-07', '09:00', before), true);
    assert.equal(isActionBeforeStart('2026-12-07', '09:00', equal), false);
    assert.equal(isActionBeforeStart('2026-12-07', '09:00', after), false);
    assert.equal(isActionBeforeStart('', '09:00', before), false);
    assert.equal(isActionBeforeStart('2026-12-07', '', before), false);
  });

  it('calculates multi-day duration when fechaAccion is passed to calculateDuration', () => {
    assert.equal(
      calculateDuration('2026-12-07', '09:00', '10:30', '2026-12-08'),
      '25 hora(s) 30 minuto(s)'
    );
    assert.equal(
      calculateDuration('2026-12-07', '10:00', '09:00', '2026-12-06'),
      ''
    );
  });

  it('computes local YYYY-MM keys and Spanish month labels deterministically', () => {
    assert.equal(getLocalMonthKey(new Date('2026-12-11T09:00:00')), '2026-12');
    assert.equal(getLocalMonthKey(new Date('2026-01-05T09:00:00')), '2026-01');
    assert.equal(formatMonthLabel('2026-12'), 'Diciembre 2026');
    assert.equal(formatMonthLabel('2026-01'), 'Enero 2026');
    assert.equal(formatMonthLabel('bad'), 'bad');
    assert.equal(formatMonthLabel(''), '');
  });

  it('extracts record month key from fecha, DD/MM/YYYY, timestamp fallback, or fechaFinal', () => {
    // Cross-month event: started 2026-11-30, finalized 2026-12-01 -> stays in 2026-11
    assert.equal(
      extractRecordMonthKey({
        fecha: '2026-11-30',
        timestamp: '2026-12-01T01:10:00-04:00',
        fechaFinal: '2026-12-01',
      }),
      '2026-11'
    );
    // Strict DD/MM/YYYY format (used by Cierre de jornada)
    assert.equal(extractRecordMonthKey({ fecha: '05/11/2026' }), '2026-11');
    // Fallback to timestamp when fecha is missing
    assert.equal(
      extractRecordMonthKey({ fecha: '', timestamp: '2026-10-15T12:00:00-04:00' }),
      '2026-10'
    );
    // Fallback to fechaFinal
    assert.equal(extractRecordMonthKey({ fechaFinal: '2026-09-20' }), '2026-09');
    // Malformed dates return ''
    assert.equal(extractRecordMonthKey({ fecha: 'invalid', timestamp: 'not-a-date' }), '');
  });

  it('collects available months sorted descending and includes current month even when empty', () => {
    const now = new Date('2026-12-11T09:00:00');
    assert.deepEqual(getAvailableMonths([], { nowDate: now }), ['2026-12']);
    assert.deepEqual(getAvailableMonths([], { nowDate: now, includeCurrentMonth: false }), []);

    const months = getAvailableMonths(
      [
        { fecha: '2026-09-04' },
        { fecha: '2026-11-28' },
        { fecha: '2026-11-02' },
        { fecha: 'invalid' },
      ],
      { nowDate: now }
    );
    assert.deepEqual(months, ['2026-12', '2026-11', '2026-09']);
  });

  it('filters records and ticket events by month key', () => {
    const events = [
      {
        id: 'EV-I-0000001',
        corr: '0000001',
        estado: 'FINALIZACION',
        fecha: '2026-11-20',
        timestamp: '2026-11-20T10:00:00',
      },
      {
        id: 'EV-I-0000002',
        corr: '0000002',
        estado: 'INICIO',
        fecha: '2026-12-05',
        timestamp: '2026-12-05T08:00:00',
      },
    ];

    assert.equal(filterRecordsByMonth(events, '').length, 2);
    assert.deepEqual(
      filterRecordsByMonth(events, '2026-11').map((e) => e.id),
      ['EV-I-0000001']
    );
    assert.deepEqual(
      prepareTicketEvents(events, { month: '2026-11' }).map((e) => e.id),
      ['EV-I-0000001']
    );
    assert.equal(prepareTicketEvents(events, { month: '' }).length, 2);
  });

  it('returns default observation messages for HUB and sectorial power failures across estados', () => {
    assert.equal(
      getDefaultObservation('Falla eléctrica en el HUB', 'INICIO'),
      'Se presenta afectación eléctrica en el HUB'
    );
    assert.equal(
      getDefaultObservation('Falla eléctrica en el HUB', 'ACTUALIZACION'),
      'Continúa la afectación eléctrica en el HUB'
    );
    assert.equal(
      getDefaultObservation('Falla eléctrica en el HUB', 'FINALIZACION'),
      'Se restableció la energía eléctrica en el HUB'
    );

    assert.equal(
      getDefaultObservation('Falla de energía en sectorial (RF)', 'INICIO'),
      'Se presenta afectación eléctrica en el sectorial'
    );
    assert.equal(
      getDefaultObservation('Falla de energía en sectorial (RF)', 'ACTUALIZACION'),
      'Continúa la afectación eléctrica en el sectorial'
    );
    assert.equal(
      getDefaultObservation('Falla de energía en sectorial (RF)', 'FINALIZACION'),
      'Se restableció la energía eléctrica en el sectorial'
    );

    // Accentless and minor wording variants
    assert.equal(
      getDefaultObservation('Falla electrica en el HUB', 'inicio'),
      'Se presenta afectación eléctrica en el HUB'
    );
    assert.equal(
      getDefaultObservation('Falla de energia en el sectorial', 'finalizacion'),
      'Se restableció la energía eléctrica en el sectorial'
    );

    // Non-matching fault types and invalid/empty states
    assert.equal(getDefaultObservation('Avería de Red', 'INICIO'), '');
    assert.equal(getDefaultObservation('Afectación OLT', 'ACTUALIZACION'), '');
    assert.equal(getDefaultObservation('Falla eléctrica en el HUB', ''), '');
    assert.equal(getDefaultObservation('Falla eléctrica en el HUB', 'OTRO'), '');
    assert.equal(getDefaultObservation('', 'INICIO'), '');
  });

  it('identifies default observations cleanly without matching customized text', () => {
    assert.equal(isDefaultObservation('Se presenta afectación eléctrica en el HUB'), true);
    assert.equal(isDefaultObservation('  Continúa la afectación eléctrica en el sectorial  '), true);
    assert.equal(isDefaultObservation('Se restableció la energía eléctrica en el HUB'), true);
    assert.equal(isDefaultObservation('Se restableció la energía eléctrica en el sectorial'), true);
    assert.equal(isDefaultObservation(''), false);
    assert.equal(isDefaultObservation('Se presenta afectación eléctrica en el HUB - banco 2'), false);
    assert.equal(isDefaultObservation('Corte de fibra'), false);
  });
});
