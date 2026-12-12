const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes HTML special characters to prevent XSS in template strings.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Returns the Spanish greeting matching the hour of day.
 */
export function getGreeting(hora) {
  const hour = parseInt(hora, 10);
  if (Number.isNaN(hour)) {
    return 'Buenas tardes';
  }
  if (hour >= 5 && hour < 12) return 'Buenos días';
  if (hour >= 12 && hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/**
 * Returns the introductory phrase for a ticket according to event estado.
 */
export function getStatusPhrase(estado) {
  if (estado === 'ACTUALIZACION') {
    return 'se envía estatus actualizado referente a la incidencia:';
  }
  if (estado === 'FINALIZACION') {
    return 'la presente tiene como finalidad informar, que se solventó la incidencia:';
  }
  return 'la presente tiene como finalidad informar, que estamos presentando la siguiente incidencia:';
}

function getStatusEmoji(estado) {
  if (estado === 'INICIO') return '🟡';
  if (estado === 'ACTUALIZACION') return '🔵';
  if (estado === 'FINALIZACION') return '🟢';
  return '🔵';
}

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normalizeTicketTime(value) {
  const str = cleanText(value);
  if (!str) return '';
  const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (match) {
    return `${match[1].padStart(2, '0')}:${match[2]}`;
  }
  return str;
}

function getEstadoLabel(estado) {
  if (estado === 'INICIO') return 'INICIO';
  if (estado === 'ACTUALIZACION') return 'ACTUALIZACIÓN';
  if (estado === 'FINALIZACION') return 'FINALIZACIÓN';
  return cleanText(estado).toUpperCase();
}

function extractLastObservationBlock(value) {
  const normalized = cleanText(value).replace(/\r\n/g, '\n');
  if (!normalized) return '';
  const blocks = normalized
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks.length ? blocks[blocks.length - 1] : '';
}

function formatWhatsAppItalic(value) {
  const normalized = cleanText(value)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  if (!normalized) return '';
  return normalized
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      const inner =
        /^_(.+)_$/.test(trimmed) && !trimmed.slice(1, -1).includes('_')
          ? trimmed.slice(1, -1).trim()
          : trimmed;
      return inner ? `_${inner}_` : '';
    })
    .join('\n');
}

function extractActionDateTime(record, estado) {
  const fechaAct = cleanText(record.fechaActualizacion);
  const match = fechaAct.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2})(?::\d{2})?)?$/);
  const dateFromUpdate = match ? match[1] : '';
  const timeFromUpdate = match && match[2] ? normalizeTicketTime(match[2]) : '';
  const actionDate =
    dateFromUpdate ||
    cleanText(record.fechaAccion) ||
    (estado === 'FINALIZACION' ? cleanText(record.fechaFinal) : '');
  const actionTime = normalizeTicketTime(record.horaAccion) || timeFromUpdate;
  return { actionDate, actionTime };
}

/**
 * Formats a consolidated or raw event record into the WhatsApp ticket text.
 */
export function formatTicketText(record) {
  const bullet = '🔹';
  const estado = cleanText(record.estado).toUpperCase() || 'INICIO';
  const estadoLabel = getEstadoLabel(estado);
  const icon = getStatusEmoji(estado);
  const phrase = getStatusPhrase(estado);
  const horaInicio = normalizeTicketTime(record.hora);
  const { actionDate, actionTime } = extractActionDateTime(record, estado);
  const greeting = getGreeting(actionTime || horaInicio);
  const analistaRaw = cleanText(record.analista);
  const analista = analistaRaw && analistaRaw.toUpperCase() !== 'S/A' ? analistaRaw : '';
  const id = cleanText(record.id);
  const fecha = cleanText(record.fecha);
  const tipoFalla = cleanText(record.tipoFalla);
  const olt = cleanText(record.olt);

  let header = `${analista ? `${analista}\n` : ''}*${greeting} estimados,*\n\n`;
  header += `${phrase.charAt(0).toUpperCase() + phrase.slice(1)}\n*${tipoFalla}* en *${olt}*\n\n*DATOS ASOCIADOS:*\n\n`;

  let body = `${bullet} *ID EVENTO:* ${id}\n${bullet} *FECHA DE INICIO:* ${fecha}\n${bullet} *HORA DE INICIO:* ${horaInicio}\n${bullet} *ESTADO:* ${icon} ${estadoLabel}\n${bullet} *TIPO DE FALLA:* ${tipoFalla}\n${bullet} *HUB / OLT:* ${olt}`;

  if (estado !== 'INICIO') {
    if (actionDate) {
      body += `\n${bullet} *FECHA DE ${estadoLabel}:* ${actionDate}`;
    }
    if (actionTime) {
      body += `\n${bullet} *HORA DE ${estadoLabel}:* ${actionTime}`;
    }
  }

  const tarjeta = cleanText(record.tarjeta);
  const pon = cleanText(record.pon);
  const cajaNap = cleanText(record.cajaNap);
  const coordenadasNap = cleanText(record.coordenadasNap);
  const tiempoAfectacion = cleanText(record.tiempoAfectacion);
  const ticket = cleanText(record.ticket);

  if (tarjeta) body += `\n${bullet} *TARJETA:* ${tarjeta}`;
  if (pon) body += `\n${bullet} *PON:* ${pon}`;
  if (cajaNap) body += `\n${bullet} *CAJA NAP:* ${cajaNap}`;
  if (coordenadasNap) body += `\n${bullet} *COORDENADAS NAP/AFT:* ${coordenadasNap}`;
  if (tiempoAfectacion) body += `\n${bullet} *T. AFECTACIÓN:* ${tiempoAfectacion}`;
  if (
    record.usuarios !== '' &&
    record.usuarios !== undefined &&
    record.usuarios !== null &&
    String(record.usuarios).trim() !== ''
  ) {
    body += `\n${bullet} *USUARIOS AFECTADOS:* ${cleanText(record.usuarios)}`;
  }
  if (ticket) body += `\n${bullet} *TICKET:* ${ticket}`;

  if (estado === 'INICIO') {
    const obsText = cleanText(record.observacion || record.observacionInicial);
    if (obsText) {
      body += `\n\n${bullet} *OBSERVACIÓN:*\n${formatWhatsAppItalic(obsText)}`;
    }
  } else if (estado === 'ACTUALIZACION') {
    const latestUpdate =
      cleanText(record.ultimaObservacionActualizacion) ||
      extractLastObservationBlock(record.observacionActualizacion) ||
      cleanText(record.observacion);
    if (latestUpdate) {
      body += `\n\n${bullet} *OBSERVACIÓN DE ACTUALIZACIÓN:*\n${formatWhatsAppItalic(latestUpdate)}`;
    }
  } else {
    const latestObs =
      cleanText(record.ultimaObservacionActualizacion) ||
      extractLastObservationBlock(record.observacionActualizacion) ||
      cleanText(record.observacion);
    if (latestObs) {
      body += `\n\n${bullet} *OBSERVACIÓN:*\n${formatWhatsAppItalic(latestObs)}`;
    }
  }

  const acciones = cleanText(record.acciones);
  if (acciones) {
    body += `\n\n${bullet} *ACCIONES IMPLEMENTADAS:*\n${formatWhatsAppItalic(acciones)}`;
  }

  const closing =
    estado === 'FINALIZACION'
      ? 'Se finaliza evento. Para su información.'
      : 'Se requiere su apoyo para gestionar las acciones necesarias para la atención de la incidencia reportada.';

  return `${header}${body}\n\n${closing}`.trim();
}

function extractTimeFromTimestamp(value) {
  const str = cleanText(value);
  if (!str) return '';
  const match = str.match(/[T ](\d{1,2}):(\d{2})(?::\d{2})?/);
  if (!match) return '';
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function formatCierreDate(value) {
  const str = cleanText(value);
  if (!str) return '';
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  if (iso) {
    return `${iso[3]}/${iso[2]}/${iso[1]}`;
  }
  const dmy = str.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:$|[T ])/);
  if (dmy) {
    return `${dmy[1]}/${dmy[2]}/${dmy[3]}`;
  }
  return '';
}

/**
 * Extracts normalized start and update/finalization dates and hours for a Cierre de jornada event.
 */
export function getCierreEventTimeInfo(record) {
  const estado = cleanText(record?.estado).toUpperCase();
  const fechaInicio = formatCierreDate(record?.fecha);
  const horaInicio = normalizeTicketTime(record?.hora);
  const inicioValue = [fechaInicio, horaInicio].filter(Boolean).join(' ');

  const fechaEvento =
    estado !== 'INICIO'
      ? formatCierreDate(record?.fechaActualizacion) ||
        formatCierreDate(record?.fechaAccion) ||
        (estado === 'FINALIZACION' ? formatCierreDate(record?.fechaFinal) : '') ||
        formatCierreDate(record?.timestamp)
      : '';
  const horaEvento =
    estado !== 'INICIO'
      ? normalizeTicketTime(record?.horaAccion) ||
        extractTimeFromTimestamp(record?.fechaActualizacion) ||
        extractTimeFromTimestamp(record?.timestamp)
      : '';
  const eventoValue = [fechaEvento, horaEvento].filter(Boolean).join(' ');

  const actionLabel =
    estado === 'FINALIZACION'
      ? 'Finalización'
      : estado === 'ACTUALIZACION'
        ? 'Actualización'
        : '';

  const parts = [];
  if (inicioValue) {
    parts.push(`Inicio: ${inicioValue}`);
  }
  if (actionLabel && eventoValue) {
    parts.push(`${actionLabel}: ${eventoValue}`);
  }

  return {
    fechaInicio,
    horaInicio,
    inicioValue,
    fechaEvento,
    horaEvento,
    eventoValue,
    actionLabel,
    summaryLabel: parts.join(' · '),
  };
}

function formatCierreEventItem(r) {
  const { inicioValue, eventoValue } = getCierreEventTimeInfo(r);
  const estado = cleanText(r?.estado).toUpperCase();
  let text = `*${r.tipoFalla} en ${r.olt}*\n🔹 ID EVENTO: ${r.id}\n🔹 Ticket: ${r.ticket || '—'}\n🔹 Usuarios: ${r.usuarios || 0}\n🔹 Estatus: ${r.estado}\n🔹 T. Afectación: ${r.tiempoAfectacion || '—'}`;
  if (inicioValue) {
    text += `\n🔹 Inicio: ${inicioValue}`;
  }
  if (estado === 'ACTUALIZACION' && eventoValue) {
    text += `\n🔹 Actualización: ${eventoValue}`;
  } else if (estado === 'FINALIZACION' && eventoValue) {
    text += `\n🔹 Finalización: ${eventoValue}`;
  }
  return text;
}

/**
 * Formats the end-of-shift ("Cierre de jornada") report text.
 */
export function formatCierreReport({
  turno,
  fecha,
  hora,
  proveedor,
  antenas,
  adicional,
  eventos,
}) {
  const allEvents = eventos || [];
  const active = allEvents.filter((r) => r.estado !== 'FINALIZACION');
  const finalized = allEvents.filter((r) => r.estado === 'FINALIZACION');

  let text = `*REPORTE DE CIERRE DE JORNADA*\n*Turno:* ${turno}\n*Fecha:* ${fecha}\n*Hora:* ${hora}\n\n`;
  text += `*PROVEEDOR DE SERVICIOS (ENLACE)*\n${(proveedor || '').trim() || 'Sin novedades.'}\n\n`;
  text += `*AVERÍAS Y/O FALLAS DE RED - ANTENAS*\n${(antenas || '').trim() || 'Sin novedades.'}\n\n`;

  const activeBlock = active.length
    ? active.map(formatCierreEventItem).join('\n\n')
    : 'Sin eventos activos pendientes por finalizar.';

  text += `*EVENTOS ACTIVOS / PENDIENTES POR FINALIZAR:*\n${activeBlock}`;

  if (finalized.length) {
    text += `\n\n*EVENTOS FINALIZADOS DEL DÍA:*\n${finalized.map(formatCierreEventItem).join('\n\n')}`;
  }

  if ((adicional || '').trim()) {
    text += `\n\n*Adicional:* ${adicional.trim()}`;
  }

  return text.trim();
}

/**
 * Extracts up to two uppercase initials from an analyst name or code.
 */
export function getInitials(name) {
  const clean = (name || '').trim();
  if (!clean) return '—';
  const parts = clean.split(/[\s/]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Formats an ISO or parseable timestamp into a friendly relative label ("Hoy, HH:MM", "Ayer, HH:MM", or "DD/MM, HH:MM").
 */
export function formatFriendlyDate(timestamp, nowDate = new Date()) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';

  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(nowDate) - startOfDay(date)) / 86400000);

  if (diffDays === 0) return `Hoy, ${time}`;
  if (diffDays === 1) return `Ayer, ${time}`;
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}, ${time}`;
}
