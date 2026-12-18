import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOC_ALLOWED_GROUPS,
  NOC_EXCLUDED_GROUPS,
  NOC_EXPIRED_THRESHOLD_MINUTES,
  NOC_OBSERVATION_KEYWORDS,
  computeNocOrderStats,
  computeRealElapsedMinutes,
  extractNocFilterOptions,
  filterNocOrders,
  filterNocScopedOrders,
  formatElapsedMinutes,
  formatNocOrderSummary,
  isNocRelevantOrder,
  normalizeNocOrderForView,
  parseElapsedMinutes,
  parseOrderCreationMs,
  resolveNocOrderSla,
  sortNocOrdersNewestFirst,
} from '../js/domain/nocOrders.js';

const SAMPLE_ORDERS = [
  {
    idOrden: 'ORD1',
    nroOrden: 'WM18778',
    nroContrato: 'WM001867',
    cliente: 'Abonado Alpha',
    statusOrden: 'CREADA',
    tipoOrden: 'ORDEN DE SERVICIOS',
    detalleTipoOrden: 'SOPORTE L2',
    fechaOrden: '11/12/2026',
    fechaCompromiso: '11/12/2026',
    observacion: 'Internet lento en sector Raúl Leoni',
    franquicia: 'WAVE MGTA',
    ciudad: 'PORLAMAR',
    sector: 'RAÚL LEONI',
    grupoTrabajo: 'CUADRILLA 1',
    razon: '',
    tiempoAtencion: '24 horas',
    tiempoTranscurrido: '10 min',
    sla: 'ok',
    slaLabel: 'Con tiempo',
    hasRejections: false,
  },
  {
    idOrden: 'ORD2',
    nroOrden: 'WM18790',
    nroContrato: 'WM015594',
    cliente: 'Abonado Beta',
    statusOrden: 'CREADA',
    tipoOrden: 'ORDEN DE RECLAMOS WAVE',
    detalleTipoOrden: 'LOS ROJO',
    fechaOrden: '10/12/2026',
    fechaCompromiso: '10/12/2026',
    observacion: 'Potencia óptica degradada',
    franquicia: 'WAVE CPNO',
    ciudad: 'CARUPANO',
    sector: 'CENTRO',
    grupoTrabajo: '',
    razon: 'FIBRA ATENUADA',
    tiempoAtencion: '12 horas',
    tiempoTranscurrido: '30 horas',
    sla: 'danger',
    slaLabel: 'Vencida',
    hasRejections: true,
  },
  {
    idOrden: 'ORD3',
    nroOrden: 'WM18801',
    nroContrato: 'WM020001',
    cliente: 'Abonado Gamma',
    statusOrden: 'CREADA',
    tipoOrden: 'ORDEN MIGRACION WAVE',
    detalleTipoOrden: 'CAMBIO PLAN',
    fechaOrden: '11/12/2026',
    fechaCompromiso: '12/12/2026',
    observacion: 'Programada para mañana',
    franquicia: 'WAVE MGTA',
    ciudad: 'PAMPATAR',
    sector: 'COSTA AZUL',
    grupoTrabajo: 'CUADRILLA 2',
    razon: '',
    tiempoAtencion: '48 horas',
    tiempoTranscurrido: '4 horas',
    sla: 'danger',
    slaLabel: 'Vencida',
    hasRejections: false,
  },
];

describe('nocOrders domain helpers', () => {
  it('computeNocOrderStats counts total and each SLA bucket without warning/Por vencer', () => {
    assert.deepEqual(computeNocOrderStats(SAMPLE_ORDERS), {
      total: 3,
      ok: 1,
      danger: 2,
      unknown: 0,
    });

    assert.deepEqual(computeNocOrderStats([{ sla: 'weird' }]), {
      total: 1,
      ok: 0,
      danger: 0,
      unknown: 1,
    });
  });

  it('converts elapsed durations into minutes and applies the 15-minute expiration threshold', () => {
    assert.equal(NOC_EXPIRED_THRESHOLD_MINUTES, 15);
    assert.equal(parseElapsedMinutes('0 horas'), 0);
    assert.equal(parseElapsedMinutes('1 hora 30 min'), 90);
    assert.equal(parseElapsedMinutes('00:14:00'), 14);
    assert.equal(parseElapsedMinutes(''), null);

    assert.equal(formatElapsedMinutes('0 horas'), '0 min');
    assert.equal(formatElapsedMinutes('1 hora'), '60 min');
    assert.equal(formatElapsedMinutes('4 horas'), '240 min');
    assert.equal(formatElapsedMinutes('1 hora 30 min'), '90 min');
    assert.equal(formatElapsedMinutes('00:14:00'), '14 min');
    assert.equal(formatElapsedMinutes(''), '');

    assert.deepEqual(resolveNocOrderSla({ tiempoTranscurrido: '14 min' }), {
      sla: 'ok',
      slaLabel: 'Con tiempo',
    });
    assert.deepEqual(resolveNocOrderSla({ tiempoTranscurrido: '15 min' }), {
      sla: 'danger',
      slaLabel: 'Vencida',
    });
    assert.deepEqual(resolveNocOrderSla({ tiempoTranscurrido: '', sla: 'warning' }), {
      sla: 'ok',
      slaLabel: 'Con tiempo',
    });

    const normalized = normalizeNocOrderForView({
      nroOrden: 'WM900',
      tiempoTranscurrido: '2 horas',
      sla: 'warning',
      slaLabel: 'Por vencer',
    });
    assert.equal(normalized.tiempoTranscurrido, '120 min');
    assert.equal(normalized.sla, 'danger');
    assert.equal(normalized.slaLabel, 'Vencida');
  });

  it('extractNocFilterOptions deduplicates, ignores empty strings, and sorts Spanish alphabetically', () => {
    const opts = extractNocFilterOptions([
      ...SAMPLE_ORDERS,
      { franquicia: '', tipoOrden: '  ' },
    ]);
    assert.deepEqual(opts, {
      franquicias: ['WAVE CPNO', 'WAVE MGTA'],
      tipos: ['ORDEN DE RECLAMOS WAVE', 'ORDEN DE SERVICIOS', 'ORDEN MIGRACION WAVE'],
    });
  });

  it('filterNocOrders filters by sla, franquicia, tipo, and accent-/case-insensitive query', () => {
    assert.equal(filterNocOrders(SAMPLE_ORDERS, { sla: 'danger' }).length, 2);
    assert.equal(filterNocOrders(SAMPLE_ORDERS, { sla: 'ok' }).length, 1);
    assert.equal(filterNocOrders(SAMPLE_ORDERS, { franquicia: 'WAVE MGTA' }).length, 2);
    assert.equal(
      filterNocOrders(SAMPLE_ORDERS, { tipo: 'ORDEN MIGRACION WAVE' })[0].nroOrden,
      'WM18801'
    );

    const accentMatch = filterNocOrders(SAMPLE_ORDERS, { query: 'raul leoni' });
    assert.equal(accentMatch.length, 1);
    assert.equal(accentMatch[0].nroOrden, 'WM18778');

    const reasonMatch = filterNocOrders(SAMPLE_ORDERS, { query: 'fibra atenuada' });
    assert.equal(reasonMatch.length, 1);
    assert.equal(reasonMatch[0].nroOrden, 'WM18790');
  });

  it('formatNocOrderSummary formats plain text summary in minutes without Por vencer or HTML', () => {
    const text = formatNocOrderSummary(SAMPLE_ORDERS[2]);
    assert.match(text, /WM18801/);
    assert.match(text, /WM020001/);
    assert.match(text, /Transcurrido 240 min/);
    assert.match(text, /SLA: Vencida/);
    assert.doesNotMatch(text, /Por vencer/);
    assert.match(text, /ORDEN MIGRACION WAVE/);
    assert.match(text, /WAVE MGTA/);
    assert.equal(text.includes('<'), false);
  });

  it('exposes allowed/excluded NOC groups and observation keywords and filters scoped orders strictly', () => {
    assert.deepEqual(NOC_ALLOWED_GROUPS, [
      'Revisiones NOC',
      'Soporte nivel 1',
      'Soporte nivel 2',
      'NOC',
    ]);
    assert.deepEqual(NOC_EXCLUDED_GROUPS, [
      'Operaciones',
      'Soporte NOC',
    ]);
    assert.deepEqual(NOC_OBSERVATION_KEYWORDS, [
      'SOPORTE L1 Y L2 (NOC)',
    ]);

    const allowedCases = [
      { idOrden: 'G1', grupoTrabajo: 'Revisiones NOC', observacion: '' },
      { idOrden: 'G2', grupoTrabajo: '  AG. - soporte nivel 1 ', observacion: '' },
      { idOrden: 'G3', grupoTrabajo: 'SOPORTE NIVEL 2', observacion: '' },
      { idOrden: 'G4', grupoTrabajo: 'NOC', observacion: '' },
      { idOrden: 'G5', grupoTrabajo: 'Monitoreo NOC', observacion: '' },
      { idOrden: 'G6', grupoTrabajo: 'NOC - Guardia', observacion: '' },
      { idOrden: 'G7', grupoTrabajo: 'NOC_L1', observacion: '' },
      { idOrden: 'G8', grupoTrabajo: 'Equipo (NOC)', observacion: '' },
      { idOrden: 'O1', grupoTrabajo: '', observacion: 'SOPORTE L1 Y L2 (NOC): INTERNET LENTO' },
      { idOrden: 'O2', grupoTrabajo: '', observacion: 'sOpOrTe   l1 y l2 (noc) revisar' },
      { idOrden: 'O3', grupoTrabajo: 'CUADRILLA 1', observacion: 'SOPORTE L1 Y L2 (NOC): apoyo remoto' },
    ];

    const excludedCases = [
      { idOrden: 'E1', grupoTrabajo: 'OPERACIONES', observacion: 'SOPORTE L1 Y L2 (NOC): INTERNET LENTO' },
      { idOrden: 'E2', grupoTrabajo: 'AG. - OPERACIONES', observacion: 'SOPORTE L1 Y L2 (NOC)' },
      { idOrden: 'E3', grupoTrabajo: '', observacion: 'Caso escalado a Soporte NOC por atenuación' },
      { idOrden: 'E4', grupoTrabajo: 'Soporte NOC', observacion: 'SOPORTE L1 Y L2 (NOC)' },
      { idOrden: 'E5', grupoTrabajo: 'Revisiones NOC', observacion: 'Derivado a Soporte NOC' },
      { idOrden: 'E6', grupoTrabajo: 'Soporte nivel 1', observacion: '', detalleTipoOrden: 'SOPORTE NOC' },
      { idOrden: 'E7', grupoTrabajo: 'Soporte nivel 10', observacion: 'Sin palabras clave' },
      { idOrden: 'E8', grupoTrabajo: 'OPERACIONES', observacion: 'Visita técnica domiciliaria' },
      { idOrden: 'E9', grupoTrabajo: '', observacion: '' },
      { idOrden: 'E10', grupoTrabajo: 'OPERACIONES NOC', observacion: '' },
      { idOrden: 'E11', grupoTrabajo: 'Monitoreo NOC', observacion: 'Derivado a Soporte NOC' },
      { idOrden: 'E12', grupoTrabajo: 'Guardia Nocturna', observacion: '' },
    ];

    for (const c of allowedCases) {
      assert.equal(isNocRelevantOrder(c), true, `Expected allowed: ${c.idOrden}`);
    }
    for (const c of excludedCases) {
      assert.equal(isNocRelevantOrder(c), false, `Expected excluded: ${c.idOrden}`);
    }

    const scoped = filterNocScopedOrders([...allowedCases, ...excludedCases]);
    assert.deepEqual(
      scoped.map((o) => o.idOrden),
      ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'O1', 'O2', 'O3']
    );
  });

  it('sortNocOrdersNewestFirst orders newest fechaOrden, smallest tiempoTranscurrido, and highest nroOrden first without mutating input', () => {
    const input = [
      { idOrden: 'OLD', nroOrden: 'WM18120', fechaOrden: '10/12/2026', tiempoTranscurrido: '24 horas' },
      { idOrden: 'MISSING', nroOrden: '', fechaOrden: '', tiempoTranscurrido: '' },
      { idOrden: 'H4', nroOrden: 'WM18778', fechaOrden: '11/12/2026', tiempoTranscurrido: '4 horas' },
      { idOrden: 'M5', nroOrden: 'WM19005', fechaOrden: '11/12/2026', tiempoTranscurrido: '5 min' },
      { idOrden: 'H0_LOW', nroOrden: 'WM18994', fechaOrden: '11/12/2026', tiempoTranscurrido: '0 horas' },
      { idOrden: 'H0_HIGH', nroOrden: 'WM19023', fechaOrden: '11/12/2026', tiempoTranscurrido: '0 horas' },
      { idOrden: 'H1', nroOrden: 'WM18978', fechaOrden: '11/12/2026', tiempoTranscurrido: '1 hora' },
    ];
    const snapshot = input.map((o) => o.idOrden);

    const sorted = sortNocOrdersNewestFirst(input);
    assert.deepEqual(input.map((o) => o.idOrden), snapshot);
    assert.deepEqual(
      sorted.map((o) => o.idOrden),
      ['H0_HIGH', 'H0_LOW', 'M5', 'H1', 'H4', 'OLD', 'MISSING']
    );
  });

  it('computes real elapsed minutes from creation timestamp to query time and prefers it over coarse tiempoTranscurrido', () => {
    const queryMs = Date.UTC(2026, 11, 14, 14, 25, 0); // 10:25:00 Caracas (UTC-4)
    const orderFromFields = {
      idOrden: 'REAL1',
      nroOrden: 'WM2100',
      fechaOrden: '14/12/2026',
      horaOrden: '09:05:25',
      tiempoTranscurrido: '0 horas',
      sla: 'ok',
    };

    const createdMs = parseOrderCreationMs(orderFromFields);
    assert.equal(createdMs, Date.UTC(2026, 11, 14, 13, 5, 25));
    assert.equal(computeRealElapsedMinutes(orderFromFields, queryMs), 79);

    const normalized = normalizeNocOrderForView(orderFromFields, { referenceNowMs: queryMs });
    assert.equal(normalized.tiempoTranscurrido, '79 min');
    assert.equal(normalized.sla, 'danger');
    assert.equal(normalized.slaLabel, 'Vencida');

    const freshOrder = {
      idOrden: 'REAL2',
      createdAt: '2026-12-14T14:15:30.000Z',
      fechaOrden: '14/12/2026',
      horaOrden: '10:15:30',
      tiempoTranscurrido: '30 min',
    };
    const normalizedFresh = normalizeNocOrderForView(freshOrder, { referenceNowMs: queryMs });
    assert.equal(normalizedFresh.tiempoTranscurrido, '9 min');
    assert.equal(normalizedFresh.sla, 'ok');
    assert.equal(normalizedFresh.slaLabel, 'Con tiempo');

    // Summary includes horaOrden when available
    const summary = formatNocOrderSummary({ ...orderFromFields, tiempoTranscurrido: '79 min' });
    assert.match(summary, /Creación 14\/12\/2026 09:05:25/);

    // Newest-first sorting uses exact creation timestamps when present
    const timeSorted = sortNocOrdersNewestFirst([
      { idOrden: 'OLDER', fechaOrden: '14/12/2026', horaOrden: '08:30:00', nroOrden: 'WM100' },
      { idOrden: 'NEWER', fechaOrden: '14/12/2026', horaOrden: '09:45:10', nroOrden: 'WM099' },
    ]);
    assert.deepEqual(timeSorted.map((o) => o.idOrden), ['NEWER', 'OLDER']);
  });
});
