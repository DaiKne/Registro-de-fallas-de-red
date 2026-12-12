import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  getGreeting,
  getStatusPhrase,
  formatTicketText,
  getCierreEventTimeInfo,
  formatCierreReport,
  getInitials,
  formatFriendlyDate,
} from '../js/domain/formatters.js';

describe('formatters domain logic', () => {
  it('escapes HTML special characters and handles nullish/numeric values', () => {
    assert.equal(escapeHtml('<script>"alert(\'x\')" & more</script>'), '&lt;script&gt;&quot;alert(&#39;x&#39;)&quot; &amp; more&lt;/script&gt;');
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
    assert.equal(escapeHtml(42), '42');
  });

  it('returns proper Spanish greeting for each time range', () => {
    assert.equal(getGreeting('05:00'), 'Buenos días');
    assert.equal(getGreeting('11:59'), 'Buenos días');
    assert.equal(getGreeting('12:00'), 'Buenas tardes');
    assert.equal(getGreeting('18:45'), 'Buenas tardes');
    assert.equal(getGreeting('19:00'), 'Buenas noches');
    assert.equal(getGreeting('02:30'), 'Buenas noches');
    assert.equal(getGreeting('invalid'), 'Buenas tardes');
  });

  it('returns status phrase by estado', () => {
    assert.equal(
      getStatusPhrase('ACTUALIZACION'),
      'se envía estatus actualizado referente a la incidencia:'
    );
    assert.equal(
      getStatusPhrase('FINALIZACION'),
      'la presente tiene como finalidad informar, que se solventó la incidencia:'
    );
    assert.equal(
      getStatusPhrase('INICIO'),
      'la presente tiene como finalidad informar, que estamos presentando la siguiente incidencia:'
    );
  });

  it('formats WhatsApp ticket for INICIO, ACTUALIZACION, and FINALIZACION', () => {
    const inicio = formatTicketText({
      id: 'EV-I-0000001',
      estado: 'INICIO',
      analista: 'David Moro',
      fecha: '2026-12-07',
      hora: '09:30',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      usuarios: 0,
      observacion: 'Fibra cortada',
    });

    assert.match(inicio, /^David Moro\n\*Buenos días estimados,\*/);
    assert.match(inicio, /🟡 INICIO/);
    assert.match(inicio, /🔹 \*USUARIOS AFECTADOS:\* 0/);
    assert.doesNotMatch(inicio, /\*HORA INICIO:\*/);
    assert.match(inicio, /Se requiere su apoyo para gestionar las acciones necesarias/);

    const finalizacion = formatTicketText({
      id: 'EV-F-0000001',
      estado: 'FINALIZACION',
      fecha: '2026-12-07',
      hora: '09:30',
      horaAccion: '19:15',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      tarjeta: '1',
      pon: '5',
      cajaNap: 'NAP-01',
      coordenadasNap: '10.9,-63.8',
      tiempoAfectacion: '9 hora(s) 45 minuto(s)',
      ticket: 'TK-99',
      observacion: 'Empalme realizado',
      acciones: 'Se fusionó hilo 4',
    });

    assert.match(finalizacion, /^\*Buenas noches estimados,\*/);
    assert.match(finalizacion, /🟢 FINALIZACIÓN/);
    assert.match(finalizacion, /🔹 \*HORA DE FINALIZACIÓN:\* 19:15/);
    assert.match(finalizacion, /🔹 \*TARJETA:\* 1/);
    assert.match(finalizacion, /🔹 \*OBSERVACIÓN:\*\n_Empalme realizado_/);
    assert.match(finalizacion, /🔹 \*ACCIONES IMPLEMENTADAS:\*\n_Se fusionó hilo 4_/);
    assert.match(finalizacion, /Se finaliza evento\. Para su información\.$/);

    const trackedUpdate = formatTicketText({
      id: 'EV-A-0000099',
      estado: 'ACTUALIZACION',
      analista: 'Lucía Silva',
      fecha: '2026-12-08',
      hora: '09:00',
      horaAccion: '11:45',
      fechaActualizacion: '2026-12-08 11:45:00',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      observacionInicial: 'Fibra cortada en troncal',
      observacion: 'Fibra cortada en troncal',
      observacionActualizacion: 'Cuadrilla en sitio\n\nEmpalme en curso',
    });

    assert.match(trackedUpdate, /🔵 ACTUALIZACIÓN/);
    assert.match(trackedUpdate, /🔹 \*FECHA DE ACTUALIZACIÓN:\* 2026-12-08\n🔹 \*HORA DE ACTUALIZACIÓN:\* 11:45/);
    assert.doesNotMatch(trackedUpdate, /2026-12-08 11:45:00/);
    assert.doesNotMatch(trackedUpdate, /OBSERVACIÓN INICIAL/);
    assert.doesNotMatch(trackedUpdate, /Fibra cortada en troncal/);
    assert.doesNotMatch(trackedUpdate, /Cuadrilla en sitio/);
    assert.match(
      trackedUpdate,
      /🔹 \*OBSERVACIÓN DE ACTUALIZACIÓN:\*\n_Empalme en curso_/
    );
  });

  it('formats multi-line WhatsApp italics, FINALIZACION latest observation only, and edge cases cleanly', () => {
    const multilineUpdate = formatTicketText({
      id: 'EV-A-0000105',
      estado: 'ACTUALIZACION',
      analista: 'S/A',
      fecha: '2026-12-08',
      hora: '9:05:00',
      fechaActualizacion: '2026-12-08 19:30:00',
      tipoFalla: 'Corte eléctrico',
      olt: 'HUB-BLUESKY',
      tarjeta: '   ',
      usuarios: '  ',
      observacionInicial: 'Corte inicial',
      observacionActualizacion: 'Nota previa',
      ultimaObservacionActualizacion: 'Primer párrafo de actualización\n\nSegundo párrafo de actualización',
      acciones: 'Línea 1\n_Línea 2_\n\n\nLínea 3',
    });

    assert.match(multilineUpdate, /^\*Buenas noches estimados,\*/);
    assert.doesNotMatch(multilineUpdate, /S\/A/);
    assert.match(multilineUpdate, /🔹 \*HORA DE INICIO:\* 09:05/);
    assert.match(multilineUpdate, /🔹 \*FECHA DE ACTUALIZACIÓN:\* 2026-12-08\n🔹 \*HORA DE ACTUALIZACIÓN:\* 19:30/);
    assert.doesNotMatch(multilineUpdate, /\*TARJETA:\*/);
    assert.doesNotMatch(multilineUpdate, /\*USUARIOS AFECTADOS:\*/);
    assert.doesNotMatch(multilineUpdate, /Corte inicial/);
    assert.doesNotMatch(multilineUpdate, /Nota previa/);
    assert.match(
      multilineUpdate,
      /🔹 \*OBSERVACIÓN DE ACTUALIZACIÓN:\*\n_Primer párrafo de actualización_\n\n_Segundo párrafo de actualización_/
    );
    assert.match(
      multilineUpdate,
      /🔹 \*ACCIONES IMPLEMENTADAS:\*\n_Línea 1_\n_Línea 2_\n\n_Línea 3_/
    );

    const finalizedFromHistory = formatTicketText({
      id: 'EV-F-0000106',
      estado: 'FINALIZACION',
      fecha: '2026-12-08',
      hora: '08:00',
      horaAccion: '14:15:00',
      fechaActualizacion: '2026-12-08 14:15:00',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      observacionInicial: 'Corte inicial',
      observacionActualizacion: 'Cuadrilla en camino\n\nServicio restablecido al 100%',
    });

    assert.match(finalizedFromHistory, /🔹 \*FECHA DE FINALIZACIÓN:\* 2026-12-08\n🔹 \*HORA DE FINALIZACIÓN:\* 14:15/);
    assert.doesNotMatch(finalizedFromHistory, /Corte inicial/);
    assert.doesNotMatch(finalizedFromHistory, /Cuadrilla en camino/);
    assert.match(finalizedFromHistory, /🔹 \*OBSERVACIÓN:\*\n_Servicio restablecido al 100%_/);

    const emptyObsInicio = formatTicketText({
      id: 'EV-I-0000107',
      estado: 'INICIO',
      fecha: '2026-12-08',
      hora: '08:00',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      observacion: '',
    });
    assert.doesNotMatch(emptyObsInicio, /_undefined_|__/);
    assert.doesNotMatch(emptyObsInicio, /\*OBSERVACIÓN:\*/);
  });

  it('formats cierre report including both active and finalized events using r.estado', () => {
    const report = formatCierreReport({
      turno: 'Nocturno',
      fecha: '07/12/2026',
      hora: '23:30:00',
      proveedor: '',
      antenas: '   ',
      adicional: 'Seguimiento en curso',
      eventos: [
        {
          id: 'EV-A-0000007',
          estado: 'ACTUALIZACION',
          tipoFalla: 'Afectación OLT',
          olt: 'OLT6-ZONA1',
          ticket: 'TK-100',
          usuarios: 18,
          tiempoAfectacion: '1 h 10 min',
        },
        {
          id: 'EV-F-0000006',
          estado: 'FINALIZACION',
          tipoFalla: 'Avería de Red',
          olt: 'HUB-BLUESKY',
          ticket: 'TK-099',
          usuarios: 12,
          tiempoAfectacion: '45 min',
        },
      ],
    });

    assert.match(report, /\*Turno:\* Nocturno/);
    assert.match(report, /\*PROVEEDOR DE SERVICIOS \(ENLACE\)\*\nSin novedades\./);
    assert.match(report, /\*AVERÍAS Y\/O FALLAS DE RED - ANTENAS\*\nSin novedades\./);
    assert.match(report, /\*EVENTOS ACTIVOS \/ PENDIENTES POR FINALIZAR:\*/);
    assert.match(report, /EV-A-0000007[\s\S]*🔹 Estatus: ACTUALIZACION/);
    assert.match(report, /\*EVENTOS FINALIZADOS DEL DÍA:\*/);
    assert.match(
      report,
      /EV-F-0000006\n🔹 Ticket: TK-099\n🔹 Usuarios: 12\n🔹 Estatus: FINALIZACION\n🔹 T\. Afectación: 45 min/
    );
    assert.doesNotMatch(report, /undefined/);
    assert.match(report, /\*Adicional:\* Seguimiento en curso$/);
  });

  it('includes start, update, and finalization dates and hours in cierre event summaries and report', () => {
    const inicioInfo = getCierreEventTimeInfo({
      estado: 'INICIO',
      fecha: '2026-12-12',
      hora: '8:30:00',
    });
    assert.deepEqual(inicioInfo, {
      fechaInicio: '12/12/2026',
      horaInicio: '08:30',
      inicioValue: '12/12/2026 08:30',
      fechaEvento: '',
      horaEvento: '',
      eventoValue: '',
      actionLabel: '',
      summaryLabel: 'Inicio: 12/12/2026 08:30',
    });

    const timeOnlyInfo = getCierreEventTimeInfo({
      estado: 'INICIO',
      hora: '8:30:00',
    });
    assert.equal(timeOnlyInfo.summaryLabel, 'Inicio: 08:30');

    const updInfo = getCierreEventTimeInfo({
      estado: 'ACTUALIZACION',
      fecha: '2026-12-11',
      hora: '22:00',
      horaAccion: '09:40',
      fechaActualizacion: '2026-12-12 09:40:00',
    });
    assert.deepEqual(updInfo, {
      fechaInicio: '11/12/2026',
      horaInicio: '22:00',
      inicioValue: '11/12/2026 22:00',
      fechaEvento: '12/12/2026',
      horaEvento: '09:40',
      eventoValue: '12/12/2026 09:40',
      actionLabel: 'Actualización',
      summaryLabel: 'Inicio: 11/12/2026 22:00 · Actualización: 12/12/2026 09:40',
    });

    const finInfo = getCierreEventTimeInfo({
      estado: 'FINALIZACION',
      fecha: '2026-12-12',
      hora: '09:00',
      fechaActualizacion: '2026-12-12 09:45:00',
    });
    assert.deepEqual(finInfo, {
      fechaInicio: '12/12/2026',
      horaInicio: '09:00',
      inicioValue: '12/12/2026 09:00',
      fechaEvento: '12/12/2026',
      horaEvento: '09:45',
      eventoValue: '12/12/2026 09:45',
      actionLabel: 'Finalización',
      summaryLabel: 'Inicio: 12/12/2026 09:00 · Finalización: 12/12/2026 09:45',
    });

    const report = formatCierreReport({
      turno: 'Diurno',
      fecha: '12/12/2026',
      hora: '15:00:00',
      proveedor: 'Sin novedades.',
      antenas: 'Sin novedades.',
      adicional: '',
      eventos: [
        {
          id: 'EV-I-0000001',
          estado: 'INICIO',
          tipoFalla: 'Avería de Red',
          olt: 'HUB-CARUPANO',
          fecha: '2026-12-12',
          hora: '08:30',
        },
        {
          id: 'EV-A-0000002',
          estado: 'ACTUALIZACION',
          tipoFalla: 'Afectación OLT',
          olt: 'OLT6-ZONA1',
          fecha: '2026-12-11',
          hora: '22:00',
          horaAccion: '09:40',
          fechaActualizacion: '2026-12-12 09:40:00',
          tiempoAfectacion: '11 h 40 min',
        },
        {
          id: 'EV-F-0000003',
          estado: 'FINALIZACION',
          tipoFalla: 'Corte eléctrico',
          olt: 'HUB-BLUESKY',
          fecha: '2026-12-12',
          hora: '09:00',
          horaAccion: '09:45',
          fechaActualizacion: '2026-12-12 09:45:00',
          tiempoAfectacion: '45 min',
        },
      ],
    });

    const ev1Block = report.split('\n\n').find((b) => b.includes('EV-I-0000001'));
    assert.ok(ev1Block);
    assert.match(ev1Block, /🔹 Inicio: 12\/12\/2026 08:30$/);
    assert.doesNotMatch(ev1Block, /Actualización:|Finalización:/);
    assert.match(
      report,
      /EV-A-0000002[\s\S]*🔹 Inicio: 11\/12\/2026 22:00\n🔹 Actualización: 12\/12\/2026 09:40/
    );
    assert.match(
      report,
      /EV-F-0000003[\s\S]*🔹 Inicio: 12\/12\/2026 09:00\n🔹 Finalización: 12\/12\/2026 09:45/
    );
  });

  it('formats cierre report when only finalized events are selected', () => {
    const report = formatCierreReport({
      turno: 'Diurno',
      fecha: '07/12/2026',
      hora: '19:00:00',
      proveedor: 'Sin novedades.',
      antenas: 'Sin novedades.',
      adicional: '',
      eventos: [
        {
          id: 'EV-F-0000010',
          estado: 'FINALIZACION',
          tipoFalla: 'Avería de Red',
          olt: 'HUB-CARUPANO',
          ticket: 'TK-150',
          usuarios: 25,
          tiempoAfectacion: '1 hora(s) 20 minuto(s)',
        },
      ],
    });

    assert.match(
      report,
      /\*EVENTOS ACTIVOS \/ PENDIENTES POR FINALIZAR:\*\nSin eventos activos pendientes por finalizar\./
    );
    assert.match(report, /\*EVENTOS FINALIZADOS DEL DÍA:\*\n\*Avería de Red en HUB-CARUPANO\*/);
    assert.match(report, /EV-F-0000010/);
  });

  it('formats cierre report empty state when no pending events are selected', () => {
    const report = formatCierreReport({
      turno: 'Diurno',
      fecha: '07/12/2026',
      hora: '14:00:00',
      proveedor: 'Todo estable',
      antenas: 'Operativas',
      adicional: '',
      eventos: [],
    });

    assert.match(report, /Sin eventos activos pendientes por finalizar\./);
    assert.doesNotMatch(report, /\*EVENTOS FINALIZADOS DEL DÍA:\*/);
    assert.doesNotMatch(report, /\*Adicional:\*/);
  });

  it('extracts two-letter initials cleanly from analyst names', () => {
    assert.equal(getInitials('David Moro'), 'DM');
    assert.equal(getInitials('Verónica Cardona'), 'VC');
    assert.equal(getInitials('S/A'), 'SA');
    assert.equal(getInitials('Andrés'), 'AN');
    assert.equal(getInitials(''), '—');
    assert.equal(getInitials(null), '—');
  });

  it('formats timestamps as Hoy, Ayer, or DD/MM with time', () => {
    const now = new Date('2026-12-07T15:00:00');
    assert.equal(formatFriendlyDate('2026-12-07T09:42:00', now), 'Hoy, 09:42');
    assert.equal(formatFriendlyDate('2026-12-06T16:30:00', now), 'Ayer, 16:30');
    assert.equal(formatFriendlyDate('2026-12-04T08:05:00', now), '04/12, 08:05');
    assert.equal(formatFriendlyDate('not-a-date', now), '—');
  });
});
