import { NEW_CARD_HIGHLIGHT_MS } from '../config.js';
import { escapeHtml, formatFriendlyDate } from '../domain/formatters.js';
import {
  computeEventStats,
  filterRecordsByMonth,
  formatMonthLabel,
  getAvailableMonths,
  getLocalDateKey,
  getLocalMonthKey,
  getStatusClass,
} from '../domain/records.js';
import {
  expandMoreGroups,
  getConsolidated,
  isDateGroupOpen,
  setFilter,
  setLiveMonth,
  store,
  toggleDateGroup,
} from '../state/store.js';
import { $, syncMonthSelectOptions } from './dom.js';
import { renderIcon } from './icons.js';

function getFriendlyStatusLabel(estado) {
  if (estado === 'INICIO') return 'Iniciado';
  if (estado === 'ACTUALIZACION') return 'Actualizado';
  if (estado === 'FINALIZACION') return 'Finalizado';
  return estado || '—';
}

function getRowIcon(estado) {
  if (estado === 'FINALIZACION') return 'check-circle';
  if (estado === 'ACTUALIZACION') return 'activity';
  return 'alert-triangle';
}

function renderTableHeader() {
  return `<div class="report-head">
    <span>Reporte</span>
    <span>Equipo / HUB</span>
    <span>Estado</span>
    <span>Actualizado</span>
    <span>Acciones</span>
  </div>`;
}

function renderReportMeta(r) {
  const parts = [];
  if (r.ticket) parts.push(`<span>Ticket: ${escapeHtml(r.ticket)}</span>`);
  if (Number(r.usuarios) > 0) parts.push(`<span>Usuarios: ${escapeHtml(r.usuarios)}</span>`);
  if (r.tiempoAfectacion) parts.push(`<span>T. afectación: ${escapeHtml(r.tiempoAfectacion)}</span>`);
  parts.push(`<span>${r.n} reg.</span>`);
  return parts.join('');
}

function renderReportRow(r) {
  const statusClass = getStatusClass(r.estado);
  const isNew = Date.now() - new Date(r.timestamp) < NEW_CARD_HIGHLIGHT_MS;
  const corrAttr = escapeHtml(r.corr);
  const friendlyTime = escapeHtml(formatFriendlyDate(r.timestamp));

  const remitirBtn =
    r.estado !== 'FINALIZACION'
      ? `<button type="button" class="btn-action btn-remitir" data-action="remitir" data-corr="${corrAttr}">${renderIcon('send', 'icon-xs')}Remitir</button>`
      : '';

  const finalizeBtn =
    r.estado !== 'FINALIZACION'
      ? `<button type="button" class="btn-action btn-final" data-action="finalize" data-corr="${corrAttr}">${renderIcon('check-circle', 'icon-xs')}Finalizar</button>`
      : '';

  return `<div class="report-row ${isNew ? 'nuevo' : ''}">
    <div class="report-main-cell">
      <div class="report-icon-box ${statusClass}">${renderIcon(getRowIcon(r.estado), 'icon-sm')}</div>
      <div class="report-main-text">
        <div class="report-title-line">
          <span class="ticket-id">${escapeHtml(r.id)}</span>
          <span class="report-title">${escapeHtml(r.tipoFalla)}</span>
          ${r.dup ? '<span class="badge dup">Revisa ID</span>' : ''}
        </div>
        <div class="report-sub">${renderReportMeta(r)}</div>
      </div>
    </div>
    <div class="report-node" title="${escapeHtml(r.olt)}">${escapeHtml(r.olt || '—')}</div>
    <div>
      <span class="status-pill ${statusClass}">
        <span class="status-dot"></span>
        <span>${escapeHtml(getFriendlyStatusLabel(r.estado))}</span>
      </span>
    </div>
    <div class="report-date">${friendlyTime}</div>
    <div class="row-actions">
      <button type="button" class="btn-action btn-update" data-action="update" data-corr="${corrAttr}">${renderIcon('edit', 'icon-xs')}Actualizar</button>
      ${remitirBtn}
      ${finalizeBtn}
      <button type="button" class="btn-action btn-ticket" data-action="ticket" data-corr="${corrAttr}">${renderIcon('ticket', 'icon-xs')}Ticket</button>
    </div>
  </div>`;
}

function updateTabCounts(stats) {
  const map = {
    '': stats.total,
    INICIO: stats.inicio,
    ACTUALIZACION: stats.actualizacion,
    FINALIZACION: stats.finalizacion,
  };
  document.querySelectorAll('#chips [data-count-for]').forEach((el) => {
    const key = el.dataset.countFor ?? '';
    el.textContent = String(map[key] ?? 0);
  });
}

function renderKpiCards(stats) {
  const container = $('kpiGrid');
  if (!container) return;

  const cards = [
    {
      filter: '',
      icon: 'clipboard-list',
      dark: false,
      value: stats.active,
      label: 'Activos',
    },
    {
      filter: 'INICIO',
      icon: 'activity',
      dark: false,
      value: stats.inicio,
      label: 'Iniciados',
    },
    {
      filter: 'ACTUALIZACION',
      icon: 'alert-triangle',
      dark: true,
      value: stats.seguimiento,
      label: 'En seguimiento',
    },
    {
      filter: 'FINALIZACION',
      icon: 'check-circle',
      dark: false,
      value: stats.finalizacion,
      label: 'Finalizados',
    },
  ];

  container.innerHTML = cards
    .map((card) => {
      const isSelected = store.filtro === card.filter;
      return `<button type="button" class="kpi-card ${isSelected ? 'active' : ''}" data-kpi-filter="${escapeHtml(card.filter)}">
        <div class="kpi-top">
          <span class="kpi-icon ${card.dark ? 'kpi-icon--dark' : ''}">${renderIcon(card.icon, 'icon-lg')}</span>
          <span class="kpi-arrow">${renderIcon('chevron-right', 'icon-sm')}</span>
        </div>
        <div class="kpi-value">${card.value}</div>
        <div class="kpi-label">${escapeHtml(card.label)}</div>
      </button>`;
    })
    .join('');
}

function applyFilterSelection(estado) {
  setFilter(estado);
  document.querySelectorAll('#chips .filter-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.e || '') === estado);
  });
  renderLiveList();
}

export function renderLiveList() {
  const allConsolidated = getConsolidated();
  const currentMonth = getLocalMonthKey();
  const months = getAvailableMonths(allConsolidated, { includeCurrentMonth: true });
  const activeMonth = store.liveMonth;

  syncMonthSelectOptions($('liveMonth'), months, {
    selectedValue: activeMonth,
    allLabel: 'Todos los meses',
    allPosition: 'last',
    currentMonth,
  });

  const monthlyEvents = filterRecordsByMonth(allConsolidated, activeMonth);
  const stats = computeEventStats(monthlyEvents);
  updateTabCounts(stats);
  renderKpiCards(stats);

  const query = ($('q')?.value || '').toLowerCase();
  const filtered = monthlyEvents.filter(
    (r) =>
      (!store.filtro || r.estado === store.filtro) &&
      (!query || JSON.stringify(r).toLowerCase().includes(query))
  );

  const active = filtered
    .filter((r) => r.estado !== 'FINALIZACION')
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const closed = filtered.filter((r) => r.estado === 'FINALIZACION');

  const periodLabel = activeMonth ? formatMonthLabel(activeMonth) : 'Todos los meses';
  const subtitle = $('listSubtitle');
  if (subtitle) {
    subtitle.textContent = `${filtered.length} de ${monthlyEvents.length} · ${periodLabel}`;
  }

  let html = '';

  if (filtered.length) {
    html += renderTableHeader();
  }

  if (active.length) {
    if (closed.length) {
      html += `<div class="report-section-label"><span>Eventos activos</span><span>${active.length}</span></div>`;
    }
    html += active.map(renderReportRow).join('');
  }

  if (closed.length) {
    const today = getLocalDateKey();
    const groups = {};
    closed.forEach((r) => {
      const dateKey = r.fechaFinal || 'Sin fecha de finalización';
      (groups[dateKey] = groups[dateKey] || []).push(r);
    });
    const dates = Object.keys(groups).sort((a, b) => b.localeCompare(a));

    html += `<div class="report-section-label"><span>Eventos finalizados</span><span>${closed.length}</span></div>`;
    dates.slice(0, store.maxGrupos).forEach((dateKey) => {
      const items = groups[dateKey].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      const isOpen = isDateGroupOpen(dateKey, today);
      const safeDate = escapeHtml(dateKey);
      const dayLabel = dateKey === today ? `Hoy (${safeDate})` : safeDate;
      html += `<div class="grp">
        <div class="grp-head" data-action="toggle-group" data-date="${safeDate}">
          <span class="grp-title">${renderIcon('calendar', 'icon-sm')}<span>${dayLabel} · ${items.length} finalizado(s)</span></span>
          <span class="arr">${renderIcon(isOpen ? 'chevron-down' : 'chevron-right', 'icon-sm')}</span>
        </div>
        <div class="${isOpen ? '' : 'is-hidden'}">${isOpen ? items.map(renderReportRow).join('') : ''}</div>
      </div>`;
    });

    if (dates.length > store.maxGrupos) {
      html += `<div class="panel-more-wrap"><button type="button" class="btn ghost w-full" data-action="more-groups">Ver más fechas (${dates.length - store.maxGrupos})</button></div>`;
    }
  }

  if (!filtered.length) {
    html = '<div class="empty">Sin eventos para mostrar.</div>';
  } else {
    html += `<div class="panel-footer"><span>Mostrando <b>${filtered.length}</b> de <b>${monthlyEvents.length}</b> (${escapeHtml(periodLabel)})</span></div>`;
  }

  const listEl = $('list');
  if (listEl) {
    listEl.innerHTML = html;
  }
}

export function setConnectionStatus(online, rowsCount) {
  const pill = $('live');
  const txt = $('liveTxt');
  const sub = $('sub');
  if (online) {
    if (pill) pill.className = 'live-pill';
    if (txt) txt.textContent = 'EN VIVO';
    if (sub) {
      sub.textContent = `Actualizado ${new Date().toLocaleTimeString('es-VE')} · ${rowsCount} registros`;
    }
  } else {
    if (pill) pill.className = 'live-pill off';
    if (txt) txt.textContent = 'SIN CONEXIÓN';
  }
}

export function showNewEventsBanner(nuevas) {
  if (!nuevas.length) return;
  const latest = nuevas[nuevas.length - 1];
  const banner = $('banner');
  if (!banner) return;
  banner.className = 'banner show';
  banner.innerHTML = `<span class="banner-inner">${renderIcon('bell', 'icon-sm')}<span><b>${nuevas.length} evento(s) nuevo(s)</b>. Último: <b>${escapeHtml(latest.id)}</b> · ${escapeHtml(latest.tipoFalla)} en ${escapeHtml(latest.olt)}.</span></span><button type="button" class="btn-action btn-ticket" data-action="go-ticket">${renderIcon('ticket', 'icon-sm')}Ver ticket</button>`;
}

export function initLiveView({ onOpenSheet, onOpenTicket, onGoToTickets, onOpenRemitir }) {
  $('q')?.addEventListener('input', renderLiveList);

  $('liveMonth')?.addEventListener('change', (event) => {
    setLiveMonth(event.target.value || '');
    renderLiveList();
  });

  $('chips')?.addEventListener('click', (event) => {
    const chipBtn = event.target.closest('.filter-btn');
    if (!chipBtn) return;
    applyFilterSelection(chipBtn.dataset.e || '');
  });

  $('kpiGrid')?.addEventListener('click', (event) => {
    const kpiBtn = event.target.closest('[data-kpi-filter]');
    if (!kpiBtn) return;
    applyFilterSelection(kpiBtn.dataset.kpiFilter || '');
  });

  $('banner')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="go-ticket"]')) {
      onGoToTickets();
    }
  });

  $('list')?.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const { action, corr, date } = actionEl.dataset;
    if (action === 'update') onOpenSheet(corr, 'ACTUALIZACION');
    else if (action === 'remitir') onOpenRemitir?.(corr);
    else if (action === 'finalize') onOpenSheet(corr, 'FINALIZACION');
    else if (action === 'ticket') onOpenTicket(corr);
    else if (action === 'toggle-group') {
      toggleDateGroup(date, getLocalDateKey());
      renderLiveList();
    } else if (action === 'more-groups') {
      expandMoreGroups();
      renderLiveList();
    }
  });
}
