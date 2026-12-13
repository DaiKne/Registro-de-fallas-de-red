import { escapeHtml, formatFriendlyDate, formatTicketText } from '../domain/formatters.js';
import {
  computeEventStats,
  extractCorrelativo,
  getAvailableMonths,
  getLocalMonthKey,
  getStatusClass,
  prepareTicketEvents,
} from '../domain/records.js';
import { getConsolidated, store } from '../state/store.js';
import { $, copyText, syncMonthSelectOptions } from './dom.js';
import { renderIcon } from './icons.js';

const TICKET_PAGE_STEP = 8;
let ticketStatus = '';
let ticketPeriod = '';
let ticketLimit = TICKET_PAGE_STEP;

function getFriendlyStatusLabel(estado) {
  if (estado === 'INICIO') return 'Iniciado';
  if (estado === 'ACTUALIZACION') return 'Actualizado';
  if (estado === 'FINALIZACION') return 'Finalizado';
  return estado || '—';
}

function updateTicketCounts(stats) {
  const map = {
    '': stats.total,
    ACTIVOS: stats.active,
    INICIO: stats.inicio,
    ACTUALIZACION: stats.actualizacion,
    FINALIZACION: stats.finalizacion,
  };
  document.querySelectorAll('#tChips [data-tcount]').forEach((el) => {
    const key = el.dataset.tcount ?? '';
    el.textContent = String(map[key] ?? 0);
  });
}

function syncTicketTabs() {
  document.querySelectorAll('#tChips .filter-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.ts || '') === ticketStatus);
  });
}

export function closeTicketModal() {
  $('ticketModal')?.classList.remove('show');
}

export function openTicketModal({
  title,
  subtitle,
  text,
  initialObs = '',
  updateDate = '',
  updateObs = '',
}) {
  $('tmTitle').textContent = title;
  $('tmBase').textContent = subtitle || '';
  const cleanInit = String(initialObs || '').trim();
  const cleanUpd = String(updateObs || '').trim();
  const cleanDate = String(updateDate || '').trim();
  if ($('tmInitObs')) $('tmInitObs').textContent = cleanInit;
  if ($('tmUpdateDate')) $('tmUpdateDate').textContent = cleanDate;
  if ($('tmUpdateObs')) $('tmUpdateObs').textContent = cleanUpd;
  $('tmUpdateObsWrap')?.classList.toggle('is-hidden', !cleanUpd);
  $('tmHistory')?.classList.toggle('is-hidden', !cleanInit && !cleanUpd);
  $('mPrev').textContent = text;
  $('ticketModal').classList.add('show');
}

export function showDirectTicket(text, record = null) {
  const corr = record?.corr || extractCorrelativo(record?.id) || null;
  store.selCorr = corr;
  renderTicketTable();
  const consolidated = corr
    ? getConsolidated().find((x) => x.corr === corr) || record
    : record;
  openTicketModal({
    title: record ? `Ticket · ${record.id}` : 'Ticket generado',
    subtitle: record
      ? `${record.tipoFalla} en ${record.olt} · ${getFriendlyStatusLabel(record.estado)}`
      : 'Listo para copiar o enviar',
    text,
    initialObs: consolidated?.observacionInicial || consolidated?.observacion || '',
    updateDate: consolidated?.fechaActualizacion || '',
    updateObs: consolidated?.observacionActualizacion || '',
  });
}

export function openTicketFor(corr) {
  const record = getConsolidated().find((x) => x.corr === corr);
  if (!record) return false;
  store.selCorr = corr;
  renderTicketTable();
  openTicketModal({
    title: `Ticket · ${record.id}`,
    subtitle: `${record.tipoFalla} en ${record.olt} · ${getFriendlyStatusLabel(record.estado)}`,
    text: formatTicketText(record),
    initialObs: record.observacionInicial || record.observacion || '',
    updateDate: record.fechaActualizacion || '',
    updateObs: record.observacionActualizacion || '',
  });
  return true;
}

export function renderTicketTable() {
  const container = $('tTable');
  if (!container) return;

  const all = getConsolidated();
  const currentMonth = getLocalMonthKey();
  const months = getAvailableMonths(all, { includeCurrentMonth: true });
  const periodSelect = $('tPeriod');
  if (periodSelect) {
    ticketPeriod = syncMonthSelectOptions(periodSelect, months, {
      selectedValue: ticketPeriod,
      allLabel: 'Todas las fechas',
      allPosition: 'first',
      currentMonth,
      extraOptions: [
        { value: 'today', label: 'Hoy' },
        { value: '7d', label: 'Últimos 7 días' },
      ],
    });
  }

  const periodEvents = prepareTicketEvents(all, { period: ticketPeriod });
  updateTicketCounts(computeEventStats(periodEvents));

  const query = $('mSearch') ? $('mSearch').value : '';
  const filtered = prepareTicketEvents(all, {
    query,
    status: ticketStatus,
    period: ticketPeriod,
  });

  if (!filtered.length) {
    container.innerHTML =
      '<div class="empty">No se encontraron eventos con estos filtros.</div>';
    return;
  }

  const visible = filtered.slice(0, ticketLimit);
  const head = `<div class="ticket-head">
    <span>Evento</span>
    <span>Equipo / HUB</span>
    <span>Estado</span>
    <span>Actualizado</span>
    <span>Acción</span>
  </div>`;

  const rowsHtml = visible
    .map((r) => {
      const statusClass = getStatusClass(r.estado);
      const isSelected = store.selCorr === r.corr;
      const corrAttr = escapeHtml(r.corr);
      return `<div class="ticket-row ${isSelected ? 'selected' : ''}" data-select-corr="${corrAttr}">
        <div class="report-main-text">
          <div class="report-title-line">
            <span class="ticket-id">${escapeHtml(r.id)}</span>
            <span class="report-title">${escapeHtml(r.tipoFalla)}</span>
          </div>
        </div>
        <div class="report-node" title="${escapeHtml(r.olt)}">${escapeHtml(r.olt || '—')}</div>
        <div>
          <span class="status-pill ${statusClass}">
            <span class="status-dot"></span>
            <span>${escapeHtml(getFriendlyStatusLabel(r.estado))}</span>
          </span>
        </div>
        <div class="report-date">${escapeHtml(formatFriendlyDate(r.timestamp))}</div>
        <div class="ticket-row-action">
          <button type="button" class="btn-action btn-ticket" data-select-corr="${corrAttr}">
            ${renderIcon('ticket', 'icon-xs')}Ver ticket
          </button>
        </div>
      </div>`;
    })
    .join('');

  const moreBtn =
    filtered.length > ticketLimit
      ? `<div class="panel-more-wrap"><button type="button" class="btn ghost w-full" data-action="more-tickets">Ver más (${filtered.length - ticketLimit})</button></div>`
      : '';

  const footer = `<div class="panel-footer"><span>Mostrando <b>${visible.length}</b> de <b>${filtered.length}</b></span></div>`;

  container.innerHTML = head + rowsHtml + moreBtn + footer;
}

export function initTicketView() {
  const modal = $('ticketModal');
  ticketStatus = '';
  ticketPeriod = '';
  ticketLimit = TICKET_PAGE_STEP;
  syncTicketTabs();

  $('mSearch')?.addEventListener('input', () => {
    ticketLimit = TICKET_PAGE_STEP;
    renderTicketTable();
  });

  $('tPeriod')?.addEventListener('change', (event) => {
    ticketPeriod = event.target.value || '';
    ticketLimit = TICKET_PAGE_STEP;
    renderTicketTable();
  });

  $('tChips')?.addEventListener('click', (event) => {
    const btn = event.target.closest('.filter-btn');
    if (!btn) return;
    ticketStatus = btn.dataset.ts || '';
    ticketLimit = TICKET_PAGE_STEP;
    syncTicketTabs();
    renderTicketTable();
  });

  $('tTable')?.addEventListener('click', (event) => {
    const moreBtn = event.target.closest('[data-action="more-tickets"]');
    if (moreBtn) {
      ticketLimit += TICKET_PAGE_STEP;
      renderTicketTable();
      return;
    }

    const rowEl = event.target.closest('[data-select-corr]');
    if (!rowEl) return;
    openTicketFor(rowEl.dataset.selectCorr);
  });

  modal?.addEventListener('click', (event) => {
    if (event.target === modal) {
      closeTicketModal();
    }
  });

  $('btnCloseTicketModal')?.addEventListener('click', closeTicketModal);
  $('btnCloseTicketFooter')?.addEventListener('click', closeTicketModal);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modal?.classList.contains('show')) {
      closeTicketModal();
    }
  });

  $('btnCopyTicket')?.addEventListener('click', () => {
    copyText($('mPrev')?.textContent || '');
  });
}
