import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADMINOLT_POLL_INTERVAL_MS, DB_SCHEMA_ID, DEFAULT_API_BASE, NOC_NOTIFICATION_SOUND_URL, NOC_POLL_INTERVAL_MS, OLT_GROUPS, POLL_INTERVAL_MS, SMARTOLT_POLL_INTERVAL_MS, STORAGE_KEY } from '../js/config.js';
import { createD1Mock, createKvMock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: (key) => data.delete(key),
  };
}

function unescapeAttr(val) {
  return String(val)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function createClassList(el) {
  const set = new Set();
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    toggle: (name, force) => {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains: (name) => set.has(name),
    _set: set,
  };
}

function createMockElement(tagName = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _hasExplicitValue = false;
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    type: '',
    checked: false,
    disabled: false,
    readOnly: false,
    required: false,
    placeholder: '',
    parentNode: null,
    children: [],
    dataset: {},
    style: {},
    classList: null,
    set className(val) {
      el.classList._set.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => el.classList._set.add(c));
    },
    get className() {
      return Array.from(el.classList._set).join(' ');
    },
    get options() {
      return el.children.filter((c) => c.tagName === 'OPTION');
    },
    get value() {
      if (el.tagName === 'SELECT') {
        const selected = el.options.find((o) => o.selected);
        if (selected) return selected.value;
        return el.options[0]?.value ?? _value;
      }
      return _value;
    },
    set value(v) {
      const str = String(v ?? '');
      _value = str;
      _hasExplicitValue = true;
      if (el.tagName === 'SELECT') {
        let matched = false;
        for (const opt of el.options) {
          if (!matched && opt.value === str) {
            opt.selected = true;
            matched = true;
          } else {
            opt.selected = false;
          }
        }
      }
    },
    get textContent() {
      return _textContent;
    },
    set textContent(v) {
      _textContent = String(v ?? '');
      if (el.tagName === 'OPTION' && !_hasExplicitValue) {
        _value = _textContent;
      }
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(html) {
      _innerHTML = String(html ?? '');
      if (_innerHTML === '') {
        el.children = [];
        return;
      }
      if (el.id === 'msOpts') {
        el.children = parseMsOptsHtml(_innerHTML, el);
      } else if (el.id === 'cList') {
        el.children = parseCierreListHtml(_innerHTML, el);
      } else if (el.id === 'gList') {
        el.children = parseGestionListHtml(_innerHTML, el);
      } else if (el.id === 'nocKpiGrid') {
        el.children = parseNocKpiHtml(_innerHTML, el);
      } else if (el.id === 'nocList') {
        el.children = parseNocListHtml(_innerHTML, el);
      } else if (el.id === 'nocNotifList') {
        el.children = parseNocNotifListHtml(_innerHTML, el);
      }
    },
    get nextElementSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.children.indexOf(el);
      return idx >= 0 && idx + 1 < el.parentNode.children.length
        ? el.parentNode.children[idx + 1]
        : null;
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      if (el.tagName === 'SELECT' && el.options.length === 1 && !el.options.some((o) => o.selected)) {
        child.selected = true;
      }
      return child;
    },
    removeChild(child) {
      el.children = el.children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(eventObj) {
      const evt = typeof eventObj === 'string' ? { type: eventObj } : eventObj;
      evt.target = evt.target || el;
      evt.stopPropagation = evt.stopPropagation || (() => {});
      for (const fn of listeners.get(evt.type) || []) {
        await fn(evt);
      }
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    focus() {},
    scrollIntoView() {},
    contains(other) {
      if (other === el) return true;
      return el.children.some((c) => c.contains?.(other));
    },
    matches(sel) {
      return matchesSimpleSelector(el, sel);
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      return queryAllInSubtree(el, sel);
    },
    querySelector(sel) {
      return queryAllInSubtree(el, sel)[0] || null;
    },
  };

  el.classList = createClassList(el);
  return el;
}

function matchesSimpleSelector(el, sel) {
  if (!el || !sel) return false;
  if (sel === 'input[type="checkbox"]') {
    return el.tagName === 'INPUT' && el.type === 'checkbox';
  }
  if (sel === 'input:checked') {
    return el.tagName === 'INPUT' && Boolean(el.checked);
  }
  if (sel === 'input') return el.tagName === 'INPUT';
  if (sel === 'option[data-dynamic="true"]') {
    return el.tagName === 'OPTION' && el.dataset?.dynamic === 'true';
  }
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel === '[data-go]') return el.dataset?.go !== undefined;
  if (sel === '[data-count-for]') return el.dataset?.countFor !== undefined;
  if (sel === '[data-tcount]') return el.dataset?.tcount !== undefined;
  if (sel === '[data-kpi-filter]') return el.dataset?.kpiFilter !== undefined;
  if (sel === '[data-action]') return el.dataset?.action !== undefined;
  if (sel === '[data-remove-olt]') return el.dataset?.removeOlt !== undefined;
  if (sel === '[data-gcount]') return el.dataset?.gcount !== undefined;
  if (sel === '[data-g-tab]') return el.dataset?.gTab !== undefined;
  if (sel === '[data-gestion-edit]') return el.dataset?.gestionEdit !== undefined;
  if (sel === '[data-gestion-delete]') return el.dataset?.gestionDelete !== undefined;
  if (sel === '[data-noc-count]') return el.dataset?.nocCount !== undefined;
  if (sel === '[data-noc-sla]') return el.dataset?.nocSla !== undefined;
  if (sel === '[data-noc-kpi]') return el.dataset?.nocKpi !== undefined;
  if (sel === '[data-noc-order]') return el.dataset?.nocOrder !== undefined;
  if (sel === '[data-notif-order]') return el.dataset?.notifOrder !== undefined;
  if (sel === '[data-overview-go]') return el.dataset?.overviewGo !== undefined;
  if (sel === '[data-overview-noc-order]') return el.dataset?.overviewNocOrder !== undefined;
  if (sel === '[data-overview-ticket]') return el.dataset?.overviewTicket !== undefined;
  return el.tagName === sel.toUpperCase();
}

function queryAllInSubtree(root, selector) {
  const parts = selector.trim().split(/\s+/);
  let frontier = [root];

  for (const part of parts) {
    const next = [];
    const collect = (node, allowSelf) => {
      if (allowSelf && matchesSimpleSelector(node, part)) {
        next.push(node);
      }
      for (const child of node.children || []) {
        collect(child, true);
      }
    };
    for (const node of frontier) {
      collect(node, false);
    }
    frontier = next;
  }
  return frontier;
}

function parseMsOptsHtml(html, parent) {
  const nodes = [];
  const tokenRe =
    /<div class="ms-group">([\s\S]*?)<\/div>|<label class="ms-opt" data-txt="([^"]*)"><input type="checkbox" value="([^"]*)"( checked)?>[\s\S]*?<\/label>/g;
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    if (match[1] !== undefined) {
      const grp = createMockElement('div');
      grp.classList.add('ms-group');
      grp.textContent = unescapeAttr(match[1]);
      grp.parentNode = parent;
      nodes.push(grp);
    } else {
      const lbl = createMockElement('label');
      lbl.classList.add('ms-opt');
      lbl.dataset.txt = unescapeAttr(match[2]);
      lbl.parentNode = parent;
      const cb = createMockElement('input');
      cb.type = 'checkbox';
      cb.value = unescapeAttr(match[3]);
      cb.checked = Boolean(match[4]);
      cb.parentNode = lbl;
      lbl.children.push(cb);
      nodes.push(lbl);
    }
  }
  return nodes;
}

function parseCierreListHtml(html, parent) {
  const nodes = [];
  const cbRe =
    /<input type="checkbox" value="([^"]*)" data-estado="([^"]*)"( checked)?>/g;
  let match;
  while ((match = cbRe.exec(html)) !== null) {
    const cb = createMockElement('input');
    cb.type = 'checkbox';
    cb.value = unescapeAttr(match[1]);
    cb.dataset.estado = unescapeAttr(match[2]);
    cb.checked = Boolean(match[3]);
    cb.parentNode = parent;
    nodes.push(cb);
  }
  return nodes;
}

function parseGestionListHtml(html, parent) {
  const nodes = [];
  const rowRe = /<div class="gestion-row" data-gestion-id="([^"]*)">([\s\S]*?)<div class="row-actions">([\s\S]*?)<\/div>\s*<\/div>/g;
  let match;
  while ((match = rowRe.exec(html)) !== null) {
    const row = createMockElement('div');
    row.classList.add('gestion-row');
    row.dataset.gestionId = unescapeAttr(match[1]);
    row.parentNode = parent;

    const labelMatch = /<span class="gestion-label">([\s\S]*?)<\/span>/.exec(match[2]);
    if (labelMatch) {
      const lbl = createMockElement('span');
      lbl.classList.add('gestion-label');
      lbl.textContent = unescapeAttr(labelMatch[1]);
      lbl.parentNode = row;
      row.children.push(lbl);
    }

    const editMatch = /data-gestion-edit="([^"]*)"/.exec(match[3]);
    if (editMatch) {
      const btn = createMockElement('button');
      btn.classList.add('btn-action', 'btn-update');
      btn.dataset.gestionEdit = unescapeAttr(editMatch[1]);
      btn.parentNode = row;
      row.children.push(btn);
    }

    const delMatch = /data-gestion-delete="([^"]*)"/.exec(match[3]);
    if (delMatch) {
      const btn = createMockElement('button');
      btn.classList.add('btn-action', 'btn-danger');
      btn.dataset.gestionDelete = unescapeAttr(delMatch[1]);
      btn.parentNode = row;
      row.children.push(btn);
    }

    nodes.push(row);
  }
  return nodes;
}

function parseNocKpiHtml(html, parent) {
  const nodes = [];
  const btnRe = /data-noc-kpi="([^"]*)"/g;
  let match;
  while ((match = btnRe.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.classList.add('kpi-card');
    btn.dataset.nocKpi = unescapeAttr(match[1]);
    btn.parentNode = parent;
    nodes.push(btn);
  }
  return nodes;
}

function parseNocListHtml(html, parent) {
  const nodes = [];
  const rowRe = /<div class="noc-row[^"]*" data-noc-order="([^"]*)">[\s\S]*?(?=<div class="noc-row|<div class="panel-more-wrap"|<div class="panel-footer"|$)/g;
  let match;
  while ((match = rowRe.exec(html)) !== null) {
    const row = createMockElement('div');
    row.classList.add('noc-row');
    row.dataset.nocOrder = unescapeAttr(match[1]);
    row.parentNode = parent;
    const btn = createMockElement('button');
    btn.classList.add('btn-action', 'btn-ticket');
    btn.dataset.action = 'noc-detail';
    btn.dataset.nocOrder = row.dataset.nocOrder;
    btn.parentNode = row;
    row.children.push(btn);
    nodes.push(row);
  }
  const actionRe = /data-action="(noc-more|noc-retry)"/g;
  let actMatch;
  while ((actMatch = actionRe.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.dataset.action = actMatch[1];
    btn.parentNode = parent;
    nodes.push(btn);
  }
  return nodes;
}

function parseNocNotifListHtml(html, parent) {
  const nodes = [];
  const itemRe = /data-notif-order="([^"]*)"/g;
  let match;
  while ((match = itemRe.exec(html)) !== null) {
    const btn = createMockElement('button');
    btn.classList.add('notif-item');
    btn.dataset.notifOrder = unescapeAttr(match[1]);
    btn.parentNode = parent;
    nodes.push(btn);
  }
  return nodes;
}

function addOption(selectEl, value, text = value, selected = false) {
  const opt = createMockElement('option');
  opt.value = value;
  opt.textContent = text;
  opt.selected = selected;
  selectEl.appendChild(opt);
  return opt;
}

function createMockDocument() {
  const elements = new Map();
  const root = createMockElement('div', '__root__');
  const body = createMockElement('body');
  const documentElement = createMockElement('html');
  const docListeners = new Map();
  const metaTheme = createMockElement('meta');
  metaTheme.setAttribute('name', 'theme-color');

  function register(id, tag = 'div') {
    const el = createMockElement(tag, id);
    elements.set(id, el);
    root.appendChild(el);
    return el;
  }

  // Register all DOM IDs used across UI modules
  const ids = [
    ['sidebar', 'aside'],
    ['sidebarBackdrop', 'div'],
    ['btnMenuToggle', 'button'],
    ['btnSidebarClose', 'button'],
    ['btnThemeToggle', 'button'],
    ['topbarDate', 'div'],
    ['topbarTitle', 'div'],
    ['btnTopNew', 'button'],
    ['pLive', 'section'],
    ['pNoc', 'section'],
    ['pAdminolt', 'section'],
    ['pSmartolt', 'section'],
    ['pTicket', 'section'],
    ['pCierre', 'section'],
    ['pOrdenesSae', 'section'],
    ['pExport', 'section'],
    ['pGestion', 'section'],
    ['authGate', 'div'],
    ['authForm', 'form'],
    ['authPinInput', 'input'],
    ['btnAuthTogglePin', 'button'],
    ['authError', 'div'],
    ['btnAuthSubmit', 'button'],
    ['btnLogout', 'button'],
    ['banner', 'div'],
    ['live', 'span'],
    ['liveTxt', 'span'],
    ['sub', 'div'],
    ['liveMonth', 'select'],
    ['kpiGrid', 'div'],
    ['chips', 'div'],
    ['q', 'input'],
    ['listSubtitle', 'p'],
    ['btnQuickExport', 'button'],
    ['list', 'div'],
    ['idEvento', 'input'],
    ['estado', 'select'],
    ['nAna', 'select'],
    ['fecha', 'input'],
    ['hora', 'input'],
    ['dAcc', 'div'],
    ['fechaAcc', 'input'],
    ['horaAcc', 'input'],
    ['tiempoAfectacion', 'input'],
    ['cat', 'select'],
    ['msOlt', 'div'],
    ['msTrigger', 'div'],
    ['msChips', 'div'],
    ['msSearch', 'input'],
    ['msOpts', 'div'],
    ['msEmpty', 'div'],
    ['tarjeta', 'input'],
    ['pon', 'input'],
    ['cajaNap', 'input'],
    ['coord', 'input'],
    ['usu', 'input'],
    ['ticket', 'input'],
    ['obs', 'textarea'],
    ['dAcciones', 'div'],
    ['acciones', 'textarea'],
    ['btnRegistrar', 'button'],
    ['cfgApiBase', 'input'],
    ['btnGuardarCfg', 'button'],
    ['tChips', 'div'],
    ['mSearch', 'input'],
    ['tPeriod', 'select'],
    ['tTable', 'div'],
    ['cTurno', 'select'],
    ['cFecha', 'input'],
    ['cHora', 'input'],
    ['cAna', 'input'],
    ['cProv', 'textarea'],
    ['cAnt', 'textarea'],
    ['cList', 'div'],
    ['cAdd', 'textarea'],
    ['cPrev', 'div'],
    ['btnCierreAll', 'button'],
    ['btnCierreActive', 'button'],
    ['btnCierreNone', 'button'],
    ['btnGuardarCierre', 'button'],
    ['btnCopiarCierre', 'button'],
    ['eScope', 'select'],
    ['eStatus', 'select'],
    ['eMonth', 'select'],
    ['eSummary', 'div'],
    ['btnExportExcel', 'button'],
    ['btnExportCsv', 'button'],
    ['btnExportJson', 'button'],
    ['eCierreMonth', 'select'],
    ['eCierreDate', 'input'],
    ['eCierreSummary', 'div'],
    ['btnExportCierresExcel', 'button'],
    ['btnExportCierresCsv', 'button'],
    ['btnExportCierresJson', 'button'],
    ['eOrdenesSaeMonth', 'select'],
    ['eOrdenesSaeAnalista', 'select'],
    ['eOrdenesSaeSummary', 'div'],
    ['btnExportOrdenesSaeExcel', 'button'],
    ['btnExportOrdenesSaeCsv', 'button'],
    ['btnExportOrdenesSaeJson', 'button'],
    ['osBanner', 'div'],
    ['osMonth', 'select'],
    ['osAnalista', 'select'],
    ['osSyncInfo', 'div'],
    ['btnOsRefresh', 'button'],
    ['osKpiGrid', 'div'],
    ['osSubtitle', 'p'],
    ['osSearch', 'input'],
    ['btnOsExportExcel', 'button'],
    ['btnOsExportCsv', 'button'],
    ['btnOsExportJson', 'button'],
    ['osList', 'div'],
    ['osDetailModal', 'div'],
    ['osModalTitle', 'h3'],
    ['osModalSubtitle', 'div'],
    ['osModalMeta', 'div'],
    ['osModalObs', 'div'],
    ['osModalCommentWrap', 'div'],
    ['osModalComment', 'div'],
    ['btnCopyOsOrder', 'button'],
    ['btnCloseOsModal', 'button'],
    ['btnCloseOsModalFooter', 'button'],
    ['sheet', 'div'],
    ['sTitle', 'h3'],
    ['sBase', 'div'],
    ['sEstado', 'select'],
    ['sAna', 'select'],
    ['sFecha', 'input'],
    ['sHora', 'input'],
    ['sTiempo', 'input'],
    ['sObs', 'textarea'],
    ['sAcc', 'textarea'],
    ['sHistoryBox', 'div'],
    ['sPrevObs', 'div'],
    ['sPrevUpdatesWrap', 'div'],
    ['sPrevUpdates', 'div'],
    ['btnGuardarCambio', 'button'],
    ['btnCancelarSheet', 'button'],
    ['ticketModal', 'div'],
    ['tmTitle', 'h3'],
    ['tmBase', 'div'],
    ['tmHistory', 'div'],
    ['tmInitObs', 'div'],
    ['tmUpdateDate', 'div'],
    ['tmUpdateObsWrap', 'div'],
    ['tmUpdateObs', 'div'],
    ['mPrev', 'div'],
    ['btnCloseTicketModal', 'button'],
    ['btnCloseTicketFooter', 'button'],
    ['btnCopyTicket', 'button'],
    ['registerModal', 'div'],
    ['rmTitle', 'h3'],
    ['rmSubtitle', 'div'],
    ['btnCloseRegisterModal', 'button'],
    ['btnCancelRegisterModal', 'button'],
    ['gTabs', 'div'],
    ['gSectionTitle', 'h2'],
    ['gSectionSubtitle', 'p'],
    ['gSearch', 'input'],
    ['btnGestionAdd', 'button'],
    ['gList', 'div'],
    ['gestionAddModal', 'div'],
    ['gNewTitle', 'h3'],
    ['gNewSubtitle', 'div'],
    ['btnCloseGestionAddModal', 'button'],
    ['gNewType', 'select'],
    ['gNewLabel', 'label'],
    ['gNewValue', 'input'],
    ['btnGestionSaveNew', 'button'],
    ['gNewSubmitLabel', 'span'],
    ['btnGestionCancelNew', 'button'],
    ['gestionModal', 'div'],
    ['gmTitle', 'h3'],
    ['gmBase', 'div'],
    ['btnCloseGestionModal', 'button'],
    ['gmLabel', 'label'],
    ['gmValue', 'input'],
    ['btnGuardarGestion', 'button'],
    ['btnCancelarGestion', 'button'],
    ['nocBanner', 'div'],
    ['nocFranq', 'select'],
    ['nocTipo', 'select'],
    ['nocSyncInfo', 'div'],
    ['btnNocRefresh', 'button'],
    ['nocKpiGrid', 'div'],
    ['nocChips', 'div'],
    ['nocSubtitle', 'p'],
    ['nocSearch', 'input'],
    ['nocList', 'div'],
    ['nocDetailModal', 'div'],
    ['nocModalTitle', 'h3'],
    ['nocModalSubtitle', 'div'],
    ['nocModalMeta', 'div'],
    ['nocModalObs', 'div'],
    ['btnCopyNocOrder', 'button'],
    ['btnCloseNocModal', 'button'],
    ['btnCloseNocModalFooter', 'button'],
    ['nocNotifWrap', 'div'],
    ['btnNocNotif', 'button'],
    ['nocNotifBadge', 'span'],
    ['nocNotifPanel', 'div'],
    ['pushNotifBar', 'div'],
    ['pushStatusText', 'span'],
    ['btnPushToggle', 'button'],
    ['pushMobileHint', 'div'],
    ['btnNocNotifClear', 'button'],
    ['nocNotifList', 'div'],
    ['btnNocNotifGoNoc', 'button'],
    ['overviewHealthBadge', 'span'],
    ['overviewSyncInfo', 'div'],
    ['btnOverviewRefresh', 'button'],
    ['overviewKpiGrid', 'div'],
    ['overviewSaeCard', 'div'],
    ['overviewSaeSubtitle', 'p'],
    ['overviewSaeMetrics', 'div'],
    ['overviewSaeList', 'div'],
    ['overviewAdminOltCard', 'div'],
    ['overviewAdminOltSubtitle', 'p'],
    ['overviewAdminOltMetrics', 'div'],
    ['overviewAdminOltList', 'div'],
    ['overviewSmartOltCard', 'div'],
    ['overviewSmartOltSubtitle', 'p'],
    ['overviewSmartOltMetrics', 'div'],
    ['overviewSmartOltList', 'div'],
    ['overviewReportsCard', 'div'],
    ['overviewReportsSubtitle', 'p'],
    ['overviewReportsMetrics', 'div'],
    ['overviewReportsList', 'div'],
    ['toast', 'div'],
  ];

  for (const [id, tag] of ids) {
    register(id, tag);
  }

  for (const id of ['pLive', 'pNoc', 'pAdminolt', 'pSmartolt', 'pTicket', 'pCierre', 'pOrdenesSae', 'pExport', 'pGestion']) {
    elements.get(id).classList.add('page');
  }
  elements.get('pLive').classList.add('on');

  const sidebarEl = elements.get('sidebar');
  for (const go of ['live', 'noc', 'adminolt', 'smartolt', 'ticket', 'cierre', 'ordenesSae', 'export', 'gestion']) {
    const navBtn = createMockElement('button');
    navBtn.classList.add('nav-item');
    if (go === 'live') navBtn.classList.add('active');
    navBtn.dataset.go = go;
    sidebarEl.appendChild(navBtn);
  }

  const nocChipsEl = elements.get('nocChips');
  for (const key of ['', 'ok', 'danger']) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (key === '') btn.classList.add('active');
    btn.dataset.nocSla = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.nocCount = key;
    countSpan.textContent = '0';
    btn.appendChild(countSpan);
    nocChipsEl.appendChild(btn);
  }

  const gNewTypeEl = elements.get('gNewType');
  addOption(gNewTypeEl, 'analistas', 'Analistas', true);
  addOption(gNewTypeEl, 'equipos', 'Equipos (HUB / OLT)');
  addOption(gNewTypeEl, 'tipos-falla', 'Tipos de fallas');

  const gTabsEl = elements.get('gTabs');
  for (const key of ['analistas', 'equipos', 'tipos-falla']) {
    const tabBtn = createMockElement('button');
    tabBtn.classList.add('filter-btn');
    if (key === 'analistas') tabBtn.classList.add('active');
    tabBtn.dataset.gTab = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.gcount = key;
    countSpan.textContent = '0';
    tabBtn.appendChild(countSpan);
    gTabsEl.appendChild(tabBtn);
  }

  const estadoEl = elements.get('estado');
  addOption(estadoEl, '', '-- Seleccionar --', true);
  addOption(estadoEl, 'INICIO');
  addOption(estadoEl, 'ACTUALIZACION');
  addOption(estadoEl, 'FINALIZACION');

  const nAnaEl = elements.get('nAna');
  addOption(nAnaEl, '', '-- Seleccionar Analista --', true);
  addOption(nAnaEl, 'David Moro');
  addOption(nAnaEl, 'Verónica Cardona');
  addOption(nAnaEl, 'S/A');

  const sAnaEl = elements.get('sAna');
  addOption(sAnaEl, 'David Moro', 'David Moro', true);
  addOption(sAnaEl, 'Verónica Cardona');
  addOption(sAnaEl, 'S/A');

  const catEl = elements.get('cat');
  addOption(catEl, '', '-- Seleccionar --', true);
  addOption(catEl, 'Avería de Red');
  addOption(catEl, 'Falla eléctrica en el HUB');
  addOption(catEl, 'Falla de energía en sectorial (RF)');

  const sEstadoEl = elements.get('sEstado');
  addOption(sEstadoEl, 'ACTUALIZACION', 'ACTUALIZACION', true);
  addOption(sEstadoEl, 'FINALIZACION');

  const cTurnoEl = elements.get('cTurno');
  addOption(cTurnoEl, 'Diurno', 'Diurno', true);
  addOption(cTurnoEl, 'Nocturno');

  const eScopeEl = elements.get('eScope');
  addOption(eScopeEl, 'consolidated', 'consolidated', true);
  addOption(eScopeEl, 'all');

  const eStatusEl = elements.get('eStatus');
  addOption(eStatusEl, '', 'Todos', true);

  const tPeriodEl = elements.get('tPeriod');
  addOption(tPeriodEl, '', 'Todas las fechas', true);
  addOption(tPeriodEl, 'today', 'Hoy');
  addOption(tPeriodEl, '7d', 'Últimos 7 días');

  const chipsEl = elements.get('chips');
  for (const key of ['', 'INICIO', 'ACTUALIZACION', 'FINALIZACION']) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (key === '') btn.classList.add('active');
    btn.dataset.e = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.countFor = key;
    countSpan.textContent = '0';
    btn.appendChild(countSpan);
    chipsEl.appendChild(btn);
  }

  const tChipsEl = elements.get('tChips');
  for (const key of ['', 'ACTIVOS', 'INICIO', 'ACTUALIZACION', 'FINALIZACION']) {
    const btn = createMockElement('button');
    btn.classList.add('filter-btn');
    if (key === '') btn.classList.add('active');
    btn.dataset.ts = key;
    const countSpan = createMockElement('span');
    countSpan.classList.add('tab-count');
    countSpan.dataset.tcount = key;
    countSpan.textContent = '0';
    btn.appendChild(countSpan);
    tChipsEl.appendChild(btn);
  }

  return {
    body,
    documentElement,
    visibilityState: 'visible',
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(tag),
    querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? metaTheme : null),
    querySelectorAll: (sel) => queryAllInSubtree(root, sel),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    async dispatchDocEvent(type, evt = {}) {
      for (const fn of docListeners.get(type) || []) {
        await fn({ type, ...evt });
      }
    },
    elements,
  };
}

const originalDescriptors = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
  confirm: Object.getOwnPropertyDescriptor(globalThis, 'confirm'),
  setInterval: Object.getOwnPropertyDescriptor(globalThis, 'setInterval'),
  clearInterval: Object.getOwnPropertyDescriptor(globalThis, 'clearInterval'),
};

const memoryStorage = createMemoryStorage({
  [`${STORAGE_KEY}_db_id`]: DB_SCHEMA_ID,
  [`${STORAGE_KEY}_rows`]: '[]',
});
const memorySessionStorage = createMemoryStorage();
let mockDoc = createMockDocument();
const intervalCalls = [];
const clearedIntervals = [];

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: memoryStorage,
});
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true,
  value: memorySessionStorage,
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: mockDoc,
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    scrollTo: () => {},
    matchMedia: () => ({ addEventListener: () => {} }),
  },
});
Object.defineProperty(globalThis, 'confirm', {
  configurable: true,
  writable: true,
  value: () => true,
});
Object.defineProperty(globalThis, 'setInterval', {
  configurable: true,
  writable: true,
  value: (fn, ms) => {
    const id = intervalCalls.length + 1;
    intervalCalls.push({ id, fn, ms });
    return id;
  },
});
Object.defineProperty(globalThis, 'clearInterval', {
  configurable: true,
  writable: true,
  value: (id) => {
    clearedIntervals.push(id);
  },
});

const {
  applySyncedRows,
  setApiBaseUrl,
  setCatalogs,
  setFilter,
  setLiveMonth,
  store,
} = await import('../js/state/store.js');
const { formatMonthLabel, getLocalMonthKey } = await import('../js/domain/records.js');
const { initLiveView, renderLiveList } = await import('../js/ui/liveView.js');
const {
  initExportView,
  refreshCierresAvailability,
  resetExportCierresCache,
  updateExportSummary,
} = await import('../js/ui/exportView.js');
const { populateOlts, initMultiselect } = await import('../js/ui/multiselect.js');
const {
  closeRegisterModal,
  initRegisterView,
  openRegisterModal,
  populateCatalogSelects,
} = await import('../js/ui/registerView.js');
const { initSheetModal, openSheet } = await import('../js/ui/sheetModal.js');
const { initTicketView, openTicketFor, renderTicketTable } = await import('../js/ui/ticketView.js');
const { initCierreView, prepareCierre } = await import('../js/ui/cierreView.js');
const {
  closeGestionAddModal,
  closeGestionModal,
  getActiveGestionTab,
  initGestionView,
  openGestionAddModal,
  openGestionEditModal,
  renderGestionView,
} = await import('../js/ui/gestionView.js');
const {
  closeNocOrderDetail,
  initNocView,
  loadNocOrders,
  openNocOrderDetail,
  renderNocOrders,
  resetNocViewState,
  startNocPolling,
  stopNocPolling,
} = await import('../js/ui/nocView.js');
const {
  resetAdminOltViewState,
  stopAdminOltPolling,
} = await import('../js/ui/adminOltView.js');
const {
  resetSmartOltViewState,
  stopSmartOltPolling,
} = await import('../js/ui/smartOltView.js');
const { resetOverviewViewState } = await import('../js/ui/overviewView.js');
const { playNotificationSound, resetNotificationAudio } = await import('../js/ui/sound.js');
const {
  disablePushNotifications,
  enablePushNotifications,
  getActivePushEndpoint,
  getPushState,
  initPushNotifications,
  notifyEventsPush,
  notifyNocOrdersPush,
  resetPushNotificationsState,
} = await import('../js/ui/pushNotifications.js');
const { clearSession, loginWithPin } = await import('../js/services/auth.js');
const { bootstrap, loadCatalogsFromApi, logout, sync } = await import('../js/main.js');

after(() => {
  logout();
  for (const [key, desc] of Object.entries(originalDescriptors)) {
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete globalThis[key];
    }
  }
});

function resetTestEnv() {
  mockDoc = createMockDocument();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: mockDoc,
  });
  setApiBaseUrl('https://reset.example/api');
  setApiBaseUrl(DEFAULT_API_BASE);
  setCatalogs({ analistas: [], tiposFalla: [], equipos: [] });
  setFilter('');
  setLiveMonth(getLocalMonthKey());
  store.editCorr = null;
  store.selCorr = null;
  intervalCalls.length = 0;
  clearedIntervals.length = 0;
  stopNocPolling();
  resetNocViewState();
  stopAdminOltPolling();
  resetAdminOltViewState();
  stopSmartOltPolling();
  resetSmartOltViewState();
  resetOverviewViewState();
  resetPushNotificationsState();
  resetExportCierresCache();
  mockDoc.visibilityState = 'visible';
  memoryStorage.removeItem(`${STORAGE_KEY}_push_enabled`);
  clearSession({ storage: memorySessionStorage });
  globalThis.confirm = () => true;
  globalThis.fetch = async (url) => {
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

describe('index.html MySQL UI integration', () => {
  it('updates cache-busting versions, icon-file-table, API base config, and MySQL cierre CTA without Drive/Apps Script references', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

    assert.match(html, /css\/variables\.css\?v=78/);
    assert.match(html, /css\/layout\.css\?v=78/);
    assert.match(html, /css\/components\.css\?v=78/);
    assert.match(html, /js\/main\.js\?v=78/);
    assert.doesNotMatch(html, /\?v=74/);
    assert.match(html, /<span>Reportes<\/span>/);
    assert.match(html, /<h1 class="hero-title">Reportes<\/h1>/);
    assert.match(html, /id="nocKpiGrid"/);
    assert.doesNotMatch(html, /data-noc-sla="warning"/);
    assert.doesNotMatch(html, /Por vencer/);
    assert.match(html, /data-go="adminolt"/);
    assert.match(html, /id="pAdminolt"/);
    assert.match(html, /data-go="smartolt"/);
    assert.match(html, /id="pSmartolt"/);
    assert.match(html, /id="adminOltTable"/);
    assert.match(html, /id="adminOltHubList"/);
    assert.match(html, /<link rel="manifest" href="manifest\.webmanifest">/);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'manifest.webmanifest')), true);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'sw.js')), true);
    assert.match(fs.readFileSync(path.join(process.cwd(), 'sw.js'), 'utf8'), /NOC_PUSH_RECEIVED/);
    assert.equal(fs.existsSync(path.join(process.cwd(), NOC_NOTIFICATION_SOUND_URL)), true);
    assert.match(html, /data-go="noc"/);
    assert.match(html, /id="pushNotifBar"/);
    assert.match(html, /id="pushStatusText"/);
    assert.match(html, /id="btnPushToggle"/);
    assert.doesNotMatch(html, /id="pNew"/);
    assert.doesNotMatch(html, /data-go="new"/);
    assert.match(html, /id="registerModal"/);
    assert.match(html, /class="sbox sbox--register"/);
    assert.match(html, /id="btnCloseRegisterModal"/);
    assert.match(html, /id="btnCancelRegisterModal"/);
    assert.match(html, /id="btnRegistrar"/);
    assert.match(html, /id="pNoc"/);
    assert.match(html, /id="nocDetailModal"/);
    assert.match(html, /id="btnNocNotif"/);
    assert.match(html, /id="nocNotifPanel"/);
    assert.match(html, /id="sHistoryBox"/);
    assert.match(html, /id="tmHistory"/);

    assert.match(html, /id="overviewKpiGrid"/);
    assert.match(html, /id="overviewSaeCard"/);
    assert.match(html, /id="liveMonth"/);
    assert.doesNotMatch(html, /id="tPeriod"/);
    assert.doesNotMatch(html, /id="tMonth"/);
    assert.doesNotMatch(html, /id="autoList"/);
    assert.doesNotMatch(html, /Tickets generados automáticamente/);

    assert.match(html, /<symbol id="icon-file-table"/);
    assert.match(html, /<symbol id="icon-trash"/);
    assert.match(html, /<use href="#icon-file-table"><\/use>/);
    assert.doesNotMatch(html, /icon-file-spreadsheet/);

    assert.match(html, /data-go="gestion"/);
    assert.match(html, /<span>Gestión<\/span>/);
    assert.match(html, /id="pGestion"/);
    assert.doesNotMatch(html, /id="pGestionNew"/);
    assert.match(html, /id="gestionAddModal"/);
    assert.match(html, /class="gestion-search-bar"/);
    assert.match(html, /id="btnGestionSaveNew"/);
    assert.doesNotMatch(html, /gestion-add-bar/);
    assert.match(html, /id="gestionModal"/);

    assert.match(html, /Configuración de conexión API MySQL/);
    assert.match(
      html,
      /URL base de la API REST \(por defecto "api" en el mismo servidor XAMPP, o URL completa si el frontend está en otro dominio\):/
    );
    assert.match(html, /id="cfgApiBase"[^>]*placeholder="api"/);
    assert.match(html, /id="btnGuardarCfg"[^>]*>Guardar conexión<\/button>/);
    assert.doesNotMatch(html, /cfgFeed/);
    assert.doesNotMatch(html, /cfgAtomic/);

    assert.match(html, /<span>Guardar cierre(?: en MySQL)?<\/span>/);
    assert.match(html, /id="eCierreMonth"/);
    assert.match(html, /id="eCierreDate"/);
    assert.match(html, /id="eCierreSummary"/);
    assert.match(html, /id="btnExportExcel"/);
    assert.match(html, /id="btnExportCsv"/);
    assert.match(html, /id="btnExportCierresExcel"/);
    assert.match(html, /id="btnExportCierresCsv"/);
    assert.match(html, /id="btnExportCierresJson"/);
    assert.doesNotMatch(html, /id="gCierreMonth"|id="gCierreDate"/);
    assert.doesNotMatch(html, /btnCorreoCierre|btnMailTicket|icon-mail|Abrir correo|Enviar correo/i);
    const htmlWithoutTeardown = html.replace(
      /<div class="sheet" id="systemTeardownModal" role="dialog" aria-modal="true" aria-labelledby="stModalTitle">[\s\S]*?<\/div>\s*<div class="toast" id="toast"><\/div>/,
      '<div class="toast" id="toast"></div>'
    );
    assert.notEqual(htmlWithoutTeardown, html);
    assert.doesNotMatch(htmlWithoutTeardown, /Drive|script\.google|SPREADSHEET_ID/i);
    assert.doesNotMatch(html, /script\.google|SPREADSHEET_ID/i);
  });
});

describe('multiselect populateOlts dynamic catalog wiring', () => {
  beforeEach(resetTestEnv);

  it('groups catalog equipments via groupEquipments, falls back to OLT_GROUPS when empty, and puts unknown row equipments under DEL REGISTRO', () => {
    populateOlts(
      [
        { olt: 'HUB-CARUPANO / Equipo Custom X' },
        { olt: 'OLT2-N5BDPZ-ZONA3' },
      ],
      [
        { id: 1, descripcion: 'HUB-CARUPANO' },
        { id: 2, descripcion: 'OLT2-N5BDPZ-ZONA3' },
        { id: 3, descripcion: '202 - OLT-HUAWEI-CARUPANO(Wavered)' },
      ]
    );

    const groups = mockDoc
      .querySelectorAll('#msOpts .ms-group')
      .map((el) => el.textContent);
    assert.deepEqual(groups, ['HUBS', 'OLT HUAWEI', 'OLT ZONAS', 'DEL REGISTRO']);

    const opts = mockDoc
      .querySelectorAll('#msOpts input')
      .map((cb) => cb.value);
    assert.deepEqual(opts, [
      'HUB-CARUPANO',
      '202 - OLT-HUAWEI-CARUPANO(Wavered)',
      'OLT2-N5BDPZ-ZONA3',
      'Equipo Custom X',
    ]);

    // Fallback to OLT_GROUPS when catalog is empty
    populateOlts([{ olt: 'Equipo Extra Local' }], []);
    const fallbackGroups = mockDoc
      .querySelectorAll('#msOpts .ms-group')
      .map((el) => el.textContent);
    for (const expectedGroup of Object.keys(OLT_GROUPS)) {
      assert.ok(fallbackGroups.includes(expectedGroup));
    }
    assert.ok(fallbackGroups.includes('DEL REGISTRO'));
  });
});

describe('registerView dynamic catalogs, config, and POST /registros', () => {
  beforeEach(resetTestEnv);

  it('hydrates #nAna, #sAna, and #cat from catalogs while preserving accent-normalized user selection', () => {
    mockDoc.getElementById('nAna').value = 'Verónica Cardona';
    mockDoc.getElementById('sAna').value = 'Verónica Cardona';
    mockDoc.getElementById('cat').value = 'Avería de Red';

    populateCatalogSelects({
      analistas: [
        { id: 1, nombre: 'Andrés Rodríguez' },
        { id: 2, nombre: 'Veronica Cardona' },
      ],
      tiposFalla: [
        { id: 10, descripcion: 'Averia de Red' },
        { id: 11, descripcion: 'Corte de Fibra' },
      ],
    });

    const nAnaOpts = mockDoc.getElementById('nAna').options.map((o) => o.value);
    assert.deepEqual(nAnaOpts, ['', 'Andrés Rodríguez', 'Veronica Cardona', 'S/A']);
    assert.equal(mockDoc.getElementById('nAna').value, 'Veronica Cardona');

    const sAnaOpts = mockDoc.getElementById('sAna').options.map((o) => o.value);
    assert.deepEqual(sAnaOpts, ['Andrés Rodríguez', 'Veronica Cardona', 'S/A']);
    assert.equal(mockDoc.getElementById('sAna').value, 'Veronica Cardona');

    const catOpts = mockDoc.getElementById('cat').options.map((o) => o.value);
    assert.deepEqual(catOpts, ['', 'Averia de Red', 'Corte de Fibra']);
    assert.equal(mockDoc.getElementById('cat').value, 'Averia de Red');
  });

  it('configures #cfgApiBase and calls setApiBaseUrl and onConfigSaved on save', async () => {
    let configSavedCalls = 0;
    initRegisterView({
      onEventRegistered: () => {},
      onConfigSaved: () => {
        configSavedCalls += 1;
      },
    });

    assert.equal(mockDoc.getElementById('cfgApiBase').value, 'api');
    mockDoc.getElementById('cfgApiBase').value = ' https://noc.example/api ';
    await mockDoc.getElementById('btnGuardarCfg').click();

    assert.equal(store.apiBaseUrl, 'https://noc.example/api');
    assert.equal(configSavedCalls, 1);
    assert.match(mockDoc.getElementById('toast').innerHTML, /Configuración de API guardada/);
  });

  it('submits POST /registros, uses authoritative res.data, and leaves no phantom row on error', async () => {
    initMultiselect();
    populateOlts([], [{ id: 1, descripcion: 'HUB-CARUPANO' }]);

    let registeredRecord = null;
    initRegisterView({
      onEventRegistered: (rec) => {
        registeredRecord = rec;
      },
      onConfigSaved: () => {},
    });
    openRegisterModal();
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), true);

    // Populate required fields
    mockDoc.getElementById('estado').value = 'INICIO';
    mockDoc.getElementById('nAna').value = 'David Moro';
    mockDoc.getElementById('fecha').value = '2026-12-08';
    mockDoc.getElementById('hora').value = '14:20';
    mockDoc.getElementById('cat').value = 'Avería de Red';
    mockDoc.getElementById('obs').value = 'Corte troncal';
    mockDoc.querySelectorAll('#msOpts input')[0].checked = true;

    // 1) Error case: must NOT add phantom record, clear form, or close modal
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'Error de base de datos', code: 'DB_ERROR' }),
    });

    await mockDoc.getElementById('btnRegistrar').click();
    assert.equal(store.rows.length, 0);
    assert.equal(registeredRecord, null);
    assert.equal(mockDoc.getElementById('obs').value, 'Corte troncal');
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), true);
    assert.match(mockDoc.getElementById('toast').innerHTML, /Error de base de datos/);

    // 2) Success case: sends JSON payload with clientUid and id: ''
    const fetchCalls = [];
    globalThis.fetch = async (url, opts) => {
      fetchCalls.push({ url, opts, body: JSON.parse(opts.body) });
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          id: 'EV-I-0000407',
          corr: '0000407',
          data: {
            dbId: 407,
            id: 'EV-I-0000407',
            estado: 'INICIO',
            analista: 'David Moro',
            fecha: '2026-12-08',
            hora: '14:20',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Corte troncal',
            timestamp: '2026-12-08T14:20:00-04:00',
            tipoRegistro: 'INICIO',
          },
        }),
      };
    };

    await mockDoc.getElementById('btnRegistrar').click();
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'api/registros');
    assert.equal(fetchCalls[0].body.id, '');
    assert.ok(fetchCalls[0].body.clientUid);
    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].dbId, 407);
    assert.equal(registeredRecord?.id, 'EV-I-0000407');
    assert.equal(mockDoc.getElementById('obs').value, '');
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), false);
    assert.match(mockDoc.getElementById('toast').innerHTML, /EV-I-0000407 registrado/);
  });

  it('submits follow-up update from #registerModal with existing correlativo, fechaAccion, horaAccion, and clientUid', async () => {
    initMultiselect();
    populateOlts([], [{ id: 1, descripcion: 'HUB-CARUPANO' }]);
    applySyncedRows([
      {
        dbId: 407,
        id: 'EV-I-0000407',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '14:20',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Corte troncal',
        timestamp: '2026-12-08T14:20:00-04:00',
        tipoRegistro: 'INICIO',
      },
    ]);

    let registeredRecord = null;
    initRegisterView({
      onEventRegistered: (rec) => {
        registeredRecord = rec;
      },
      onConfigSaved: () => {},
    });

    mockDoc.getElementById('estado').value = 'ACTUALIZACION';
    mockDoc.getElementById('idEvento').value = 'EV-I-0000407';
    mockDoc.getElementById('nAna').value = 'David Moro';
    mockDoc.getElementById('fecha').value = '2026-12-08';
    mockDoc.getElementById('hora').value = '14:20';
    mockDoc.getElementById('fechaAcc').value = '2026-12-08';
    mockDoc.getElementById('horaAcc').value = '15:05';
    mockDoc.getElementById('cat').value = 'Avería de Red';
    mockDoc.getElementById('obs').value = 'Empalme en progreso';
    mockDoc.getElementById('acciones').value = 'Fusión de fibra';
    mockDoc.querySelectorAll('#msOpts input')[0].checked = true;

    let sentBody = null;
    globalThis.fetch = async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          id: 'EV-A-0000407',
          corr: '0000407',
          data: {
            dbId: 408,
            id: 'EV-A-0000407',
            estado: 'ACTUALIZACION',
            analista: 'David Moro',
            fecha: '2026-12-08',
            hora: '14:20',
            horaAccion: '15:05',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Empalme en progreso',
            acciones: 'Fusión de fibra',
            timestamp: '2026-12-08T15:05:00-04:00',
            tipoRegistro: 'ACTUALIZACION',
          },
        }),
      };
    };

    await mockDoc.getElementById('btnRegistrar').click();
    assert.equal(sentBody.id, 'EV-A-0000407');
    assert.equal(sentBody.observacion, 'Corte troncal');
    assert.equal(sentBody.observacionActualizacion, 'Empalme en progreso');
    assert.equal(sentBody.fechaActualizacion, '2026-12-08 15:05:00');
    assert.equal(sentBody.fechaAccion, '2026-12-08');
    assert.equal(sentBody.horaAccion, '15:05');
    assert.equal(sentBody.acciones, 'Fusión de fibra');
    assert.ok(sentBody.clientUid);
    assert.equal(store.rows.length, 2);
    assert.equal(registeredRecord?.corr, '0000407');
    assert.equal(registeredRecord?.ultimaObservacionActualizacion, 'Empalme en progreso');
  });

  it('auto-fills and updates default observations in #obs for HUB and sectorial power failures without overwriting custom text', async () => {
    let registeredRecord = null;
    initRegisterView({
      onEventRegistered: (rec) => {
        registeredRecord = rec;
      },
      onConfigSaved: () => {},
    });

    const estadoEl = mockDoc.getElementById('estado');
    const catEl = mockDoc.getElementById('cat');
    const obsEl = mockDoc.getElementById('obs');

    // HUB power failure: INICIO -> ACTUALIZACION -> FINALIZACION
    estadoEl.value = 'INICIO';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, '');

    obsEl.classList.add('field-invalid');
    obsEl.setAttribute('aria-invalid', 'true');
    catEl.value = 'Falla eléctrica en el HUB';
    await catEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Se presenta afectación eléctrica en el HUB');
    assert.equal(obsEl.classList.contains('field-invalid'), false);
    assert.equal(obsEl.getAttribute('aria-invalid'), null);

    estadoEl.value = 'ACTUALIZACION';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Continúa la afectación eléctrica en el HUB');

    estadoEl.value = 'FINALIZACION';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Se restableció la energía eléctrica en el HUB');

    // Switching to non-power fault clears unedited default
    catEl.value = 'Avería de Red';
    await catEl.dispatchEvent('change');
    assert.equal(obsEl.value, '');

    // Sectorial power failure: selecting cat first, then estado
    catEl.value = 'Falla de energía en sectorial (RF)';
    await catEl.dispatchEvent('change');
    estadoEl.value = 'INICIO';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Se presenta afectación eléctrica en el sectorial');

    estadoEl.value = 'ACTUALIZACION';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Continúa la afectación eléctrica en el sectorial');

    estadoEl.value = 'FINALIZACION';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Se restableció la energía eléctrica en el sectorial');

    // Custom text in #obs must never be overwritten
    obsEl.value = 'Nota personalizada del analista';
    estadoEl.value = 'ACTUALIZACION';
    await estadoEl.dispatchEvent('change');
    catEl.value = 'Falla eléctrica en el HUB';
    await catEl.dispatchEvent('change');
    assert.equal(obsEl.value, 'Nota personalizada del analista');
  });

  it('auto-fills #obs when typing an existing power-failure idEvento in ACTUALIZACION/FINALIZACION with #cat empty', async () => {
    applySyncedRows([
      {
        dbId: 501,
        id: 'EV-I-0000501',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '09:00',
        tipoFalla: 'Falla eléctrica en el HUB',
        olt: 'HUB-CARUPANO',
        observacion: 'Se presenta afectación eléctrica en el HUB',
        timestamp: '2026-12-08T09:00:00-04:00',
        tipoRegistro: 'INICIO',
      },
    ]);

    let registeredRecord = null;
    initRegisterView({
      onEventRegistered: (rec) => {
        registeredRecord = rec;
      },
      onConfigSaved: () => {},
    });

    const estadoEl = mockDoc.getElementById('estado');
    const idEl = mockDoc.getElementById('idEvento');
    const obsEl = mockDoc.getElementById('obs');

    estadoEl.value = 'FINALIZACION';
    await estadoEl.dispatchEvent('change');
    assert.equal(obsEl.value, '');

    idEl.value = 'EV-I-0000501';
    await idEl.dispatchEvent('input');
    assert.equal(obsEl.value, 'Se restableció la energía eléctrica en el HUB');
  });

  it('opens #registerModal from #btnTopNew, preserves drafts on reopen, stays open on backdrop click, and closes on controls and Escape', async () => {
    setApiBaseUrl('https://noc.example/api');
    let registeredRecord = null;
    initRegisterView({
      onEventRegistered: (rec) => {
        registeredRecord = rec;
      },
      onConfigSaved: () => {},
    });

    const modal = mockDoc.getElementById('registerModal');
    const msOlt = mockDoc.getElementById('msOlt');
    const obsEl = mockDoc.getElementById('obs');
    obsEl.classList.add('field-invalid');
    obsEl.setAttribute('aria-invalid', 'true');

    openRegisterModal();
    assert.equal(modal.classList.contains('show'), true);
    assert.equal(mockDoc.getElementById('cfgApiBase').value, 'https://noc.example/api');
    assert.equal(obsEl.classList.contains('field-invalid'), false);
    assert.ok(mockDoc.getElementById('fecha').value);
    assert.ok(mockDoc.getElementById('hora').value);

    // Draft is preserved if modal is closed and reopened
    mockDoc.getElementById('estado').value = 'INICIO';
    obsEl.value = 'Borrador en curso';
    await mockDoc.getElementById('btnCloseRegisterModal').click();
    assert.equal(modal.classList.contains('show'), false);

    openRegisterModal();
    assert.equal(modal.classList.contains('show'), true);
    assert.equal(obsEl.value, 'Borrador en curso');

    // Cancel button closes modal
    await mockDoc.getElementById('btnCancelRegisterModal').click();
    assert.equal(modal.classList.contains('show'), false);

    // Backdrop click does NOT close modal
    openRegisterModal();
    await modal.dispatchEvent({ type: 'click', target: modal });
    assert.equal(modal.classList.contains('show'), true);
    closeRegisterModal();
    assert.equal(modal.classList.contains('show'), false);

    // Escape closes #msOlt dropdown first, then #registerModal on second Escape
    openRegisterModal();
    msOlt.classList.add('open');
    await mockDoc.dispatchDocEvent('keydown', { key: 'Escape' });
    assert.equal(msOlt.classList.contains('open'), false);
    assert.equal(modal.classList.contains('show'), true);

    await mockDoc.dispatchDocEvent('keydown', { key: 'Escape' });
    assert.equal(modal.classList.contains('show'), false);

    // Close helper also works directly
    openRegisterModal();
    closeRegisterModal();
    assert.equal(modal.classList.contains('show'), false);

    // After bootstrap(), clicking #btnTopNew opens #registerModal while keeping #pLive active
    globalThis.fetch = async (url) => {
      if (url.startsWith('api/catalogs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: { analistas: [], tiposFalla: [], equipos: [] } }),
        };
      }
      if (url.startsWith('api/registros')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, data: [], maxId: 0, totalCount: 0 }) };
      }
      if (url.startsWith('api/noc/ordenes')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: [],
            totalCount: 0,
            returnedCount: 0,
            truncated: false,
            fetchedAt: '2026-12-11T18:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/adminolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            olts: [],
            hubOnus: [],
            excludedCount: 0,
            fetchedAt: '2026-12-12T16:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/smartolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            hasData: false,
            stale: true,
            ageSeconds: null,
            agentHealth: { status: 'unknown' },
            data: null,
            collectedAt: null,
            receivedAt: null,
          }),
        };
      }
      if (url.startsWith('api/push/public-key')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    loginWithPin('wave2026', { storage: memorySessionStorage });
    bootstrap();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await mockDoc.getElementById('btnTopNew').click();
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), true);
    assert.equal(mockDoc.getElementById('pLive').classList.contains('on'), true);
  });
});

describe('sheetModal MySQL POST and 409 conflict handling', () => {
  beforeEach(resetTestEnv);

  it('handles 409 EVENT_ALREADY_FINALIZED by syncing via onConflict without adding a phantom row or losing modal inputs', async () => {
    applySyncedRows([
      {
        dbId: 100,
        id: 'EV-I-0000100',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Inicio',
        timestamp: '2026-12-08T08:00:00-04:00',
        tipoRegistro: 'INICIO',
      },
    ]);

    let conflictCalls = 0;
    let savedCalls = 0;
    initSheetModal({
      onSaved: () => {
        savedCalls += 1;
      },
      onConflict: () => {
        conflictCalls += 1;
      },
    });

    openSheet('0000100', 'FINALIZACION');
    mockDoc.getElementById('sFecha').value = '2026-12-08';
    mockDoc.getElementById('sHora').value = '10:30';
    mockDoc.getElementById('sObs').value = 'Restablecido';
    mockDoc.getElementById('sAcc').value = 'Cambio de patchcord';

    globalThis.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        code: 'EVENT_ALREADY_FINALIZED',
        error: 'Este evento ya se encuentra finalizado',
      }),
    });

    await mockDoc.getElementById('btnGuardarCambio').click();
    assert.equal(store.rows.length, 1);
    assert.equal(conflictCalls, 1);
    assert.equal(savedCalls, 0);
    assert.ok(mockDoc.getElementById('sheet').classList.contains('show'));
    assert.equal(mockDoc.getElementById('sObs').value, 'Restablecido');
    assert.match(mockDoc.getElementById('toast').innerHTML, /ya se encuentra finalizado/);
  });

  it('saves follow-up record via createRegistro with fechaAccion and clientUid and closes modal on success', async () => {
    applySyncedRows([
      {
        dbId: 100,
        id: 'EV-I-0000100',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Inicio',
        timestamp: '2026-12-08T08:00:00-04:00',
        tipoRegistro: 'INICIO',
      },
    ]);

    let savedRec = null;
    initSheetModal({
      onSaved: (rec) => {
        savedRec = rec;
      },
    });

    openSheet('0000100', 'ACTUALIZACION');
    assert.equal(mockDoc.getElementById('sPrevObs').textContent, 'Inicio');
    mockDoc.getElementById('sFecha').value = '2026-12-08';
    mockDoc.getElementById('sHora').value = '09:15';
    mockDoc.getElementById('sObs').value = 'Equipo en sitio';

    let sentBody = null;
    globalThis.fetch = async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          ok: true,
          id: 'EV-A-0000100',
          corr: '0000100',
          data: {
            dbId: 101,
            id: 'EV-A-0000100',
            estado: 'ACTUALIZACION',
            analista: 'David Moro',
            fecha: '2026-12-08',
            hora: '08:00',
            horaAccion: '09:15',
            fechaActualizacion: '2026-12-08 09:15:00',
            tipoFalla: 'Avería de Red',
            olt: 'HUB-CARUPANO',
            observacion: 'Inicio',
            observacionActualizacion: 'Equipo en sitio',
            timestamp: '2026-12-08T09:15:00-04:00',
            tipoRegistro: 'ACTUALIZACION',
          },
        }),
      };
    };

    await mockDoc.getElementById('btnGuardarCambio').click();
    assert.equal(sentBody.observacion, 'Inicio');
    assert.equal(sentBody.observacionActualizacion, 'Equipo en sitio');
    assert.equal(sentBody.fechaActualizacion, '2026-12-08 09:15:00');
    assert.equal(sentBody.fechaAccion, '2026-12-08');
    assert.ok(sentBody.clientUid);
    assert.equal(store.rows.length, 2);
    assert.equal(savedRec?.id, 'EV-A-0000100');
    assert.equal(savedRec?.corr, '0000100');
    assert.equal(savedRec?.ultimaObservacionActualizacion, 'Equipo en sitio');
    assert.equal(mockDoc.getElementById('sheet').classList.contains('show'), false);

    // Reopen sheet after update -> #sPrevObs preserves initial observation and #sPrevUpdates shows previous update
    openSheet('0000100', 'ACTUALIZACION');
    assert.equal(mockDoc.getElementById('sPrevObs').textContent, 'Inicio');
    assert.match(mockDoc.getElementById('sPrevUpdates').textContent, /Equipo en sitio/);
    assert.equal(mockDoc.getElementById('sPrevUpdatesWrap').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('sObs').value, '');
  });

  it('pre-fills and updates #sObs defaults for HUB and sectorial power failures while preserving custom edits', async () => {
    applySyncedRows([
      {
        dbId: 301,
        id: 'EV-I-0000301',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '08:00',
        tipoFalla: 'Falla eléctrica en el HUB',
        olt: 'HUB-CARUPANO',
        observacion: 'Se presenta afectación eléctrica en el HUB',
        timestamp: '2026-12-08T08:00:00-04:00',
        tipoRegistro: 'INICIO',
      },
      {
        dbId: 302,
        id: 'EV-I-0000302',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '08:30',
        tipoFalla: 'Falla de energía en sectorial (RF)',
        olt: 'Nodo Pinamar',
        observacion: 'Se presenta afectación eléctrica en el sectorial',
        timestamp: '2026-12-08T08:30:00-04:00',
        tipoRegistro: 'INICIO',
      },
    ]);

    initSheetModal({});

    const sEstadoEl = mockDoc.getElementById('sEstado');
    const sObsEl = mockDoc.getElementById('sObs');

    openSheet('0000301', 'ACTUALIZACION');
    assert.equal(sObsEl.value, 'Continúa la afectación eléctrica en el HUB');

    sEstadoEl.value = 'FINALIZACION';
    await sEstadoEl.dispatchEvent('change');
    assert.equal(sObsEl.value, 'Se restableció la energía eléctrica en el HUB');

    openSheet('0000302', 'FINALIZACION');
    assert.equal(sObsEl.value, 'Se restableció la energía eléctrica en el sectorial');

    sEstadoEl.value = 'ACTUALIZACION';
    await sEstadoEl.dispatchEvent('change');
    assert.equal(sObsEl.value, 'Continúa la afectación eléctrica en el sectorial');

    // Custom edit in #sObs is preserved when #sEstado changes
    sObsEl.value = 'Planta encendida por técnico';
    sEstadoEl.value = 'FINALIZACION';
    await sEstadoEl.dispatchEvent('change');
    assert.equal(sObsEl.value, 'Planta encendida por técnico');

    // Reopening forces the appropriate default for the target action
    openSheet('0000302', 'ACTUALIZACION');
    assert.equal(sObsEl.value, 'Continúa la afectación eléctrica en el sectorial');

    // Backdrop click does NOT close #sheet, explicit cancel button does
    const sheetEl = mockDoc.getElementById('sheet');
    assert.equal(sheetEl.classList.contains('show'), true);
    await sheetEl.dispatchEvent({ type: 'click', target: sheetEl });
    assert.equal(sheetEl.classList.contains('show'), true);
    await mockDoc.getElementById('btnCancelarSheet').click();
    assert.equal(sheetEl.classList.contains('show'), false);
  });
});

describe('ticketView observation history rendering', () => {
  beforeEach(resetTestEnv);

  it('displays full history in #tmHistory while #mPrev contains only the latest update observation', async () => {
    initTicketView();
    applySyncedRows([
      {
        dbId: 200,
        id: 'EV-I-0000200',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-08',
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Corte inicial en enlace',
        timestamp: '2026-12-08T08:00:00-04:00',
        tipoRegistro: 'INICIO',
      },
      {
        dbId: 201,
        id: 'EV-A-0000200',
        estado: 'ACTUALIZACION',
        analista: 'Lucía Silva',
        fecha: '2026-12-08',
        hora: '08:00',
        horaAccion: '09:45',
        fechaActualizacion: '2026-12-08 09:45:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Corte inicial en enlace',
        observacionActualizacion: 'Cuadrilla en sitio',
        timestamp: '2026-12-08T09:45:00-04:00',
        tipoRegistro: 'ACTUALIZACION',
      },
      {
        dbId: 202,
        id: 'EV-A-0000200',
        estado: 'ACTUALIZACION',
        analista: 'Lucía Silva',
        fecha: '2026-12-08',
        hora: '08:00',
        horaAccion: '10:30',
        fechaActualizacion: '2026-12-08 10:30:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Corte inicial en enlace',
        observacionActualizacion: 'Cuadrilla en sitio\n\nEmpalme en curso',
        timestamp: '2026-12-08T10:30:00-04:00',
        tipoRegistro: 'ACTUALIZACION',
      },
    ]);

    const opened = openTicketFor('0000200');
    assert.equal(opened, true);
    assert.equal(mockDoc.getElementById('tmHistory').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('tmInitObs').textContent, 'Corte inicial en enlace');
    assert.match(mockDoc.getElementById('tmUpdateDate').textContent, /2026-12-08 10:30:00/);
    assert.equal(mockDoc.getElementById('tmUpdateObs').textContent, 'Cuadrilla en sitio\n\nEmpalme en curso');
    const preview = mockDoc.getElementById('mPrev').textContent;
    assert.match(preview, /🔵 ACTUALIZACIÓN/);
    assert.match(preview, /🔹 \*FECHA DE ACTUALIZACIÓN:\* 2026-12-08\n🔹 \*HORA DE ACTUALIZACIÓN:\* 10:30/);
    assert.match(preview, /🔹 \*OBSERVACIÓN DE ACTUALIZACIÓN:\*\n_Empalme en curso_/);
    assert.doesNotMatch(preview, /OBSERVACIÓN INICIAL/);
    assert.doesNotMatch(preview, /Corte inicial en enlace/);
    assert.doesNotMatch(preview, /Cuadrilla en sitio/);

    // Backdrop click does NOT close #ticketModal, explicit close button does
    const ticketModalEl = mockDoc.getElementById('ticketModal');
    assert.equal(ticketModalEl.classList.contains('show'), true);
    await ticketModalEl.dispatchEvent({ type: 'click', target: ticketModalEl });
    assert.equal(ticketModalEl.classList.contains('show'), true);
    await mockDoc.getElementById('btnCloseTicketModal').click();
    assert.equal(ticketModalEl.classList.contains('show'), false);
  });
});

describe('cierreView MySQL persistence', () => {
  beforeEach(resetTestEnv);

  it('handles persisted, MIGRATION_REQUIRED, and HTTP error responses from saveCierreJornada', async () => {
    initCierreView();
    prepareCierre();

    let sentPayload = null;
    globalThis.fetch = async (_url, opts) => {
      sentPayload = JSON.parse(opts.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, persisted: true, id: 7 }),
      };
    };

    await mockDoc.getElementById('btnGuardarCierre').click();
    assert.equal(Object.hasOwn(sentPayload, 'action'), false);
    assert.equal(Object.hasOwn(sentPayload, 'archivoDestino'), false);
    assert.match(mockDoc.getElementById('toast').innerHTML, /Reporte de cierre guardado en MySQL/);

    globalThis.fetch = async () => ({
      ok: false,
      status: 501,
      json: async () => ({
        ok: false,
        code: 'MIGRATION_REQUIRED',
        error: 'La tabla cierres_jornada no está instalada',
      }),
    });

    await mockDoc.getElementById('btnGuardarCierre').click();
    assert.match(mockDoc.getElementById('toast').innerHTML, /001_enhancements\.sql/);

    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'Fallo al guardar cierre' }),
    });

    await mockDoc.getElementById('btnGuardarCierre').click();
    assert.match(mockDoc.getElementById('toast').innerHTML, /Fallo al guardar cierre/);
  });

  it('displays start, update, and finalization dates and hours in #cList and #cPrev for today events', () => {
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const todayDmy = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const prevKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const prevDmy = `${String(yesterday.getDate()).padStart(2, '0')}/${String(yesterday.getMonth() + 1).padStart(2, '0')}/${yesterday.getFullYear()}`;

    applySyncedRows([
      {
        dbId: 701,
        id: 'EV-I-0000701',
        estado: 'INICIO',
        fecha: todayKey,
        hora: '08:15',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Inicio',
        timestamp: `${todayKey}T08:15:00-04:00`,
        tipoRegistro: 'INICIO',
      },
      {
        dbId: 702,
        id: 'EV-A-0000702',
        estado: 'ACTUALIZACION',
        fecha: prevKey,
        hora: '22:00',
        horaAccion: '10:20',
        fechaActualizacion: `${todayKey} 10:20:00`,
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        observacion: 'Corte',
        observacionActualizacion: 'En revisión',
        timestamp: `${todayKey}T10:20:00-04:00`,
        tipoRegistro: 'ACTUALIZACION',
      },
      {
        dbId: 703,
        id: 'EV-F-0000703',
        estado: 'FINALIZACION',
        fecha: todayKey,
        hora: '11:00',
        horaAccion: '11:45',
        fechaActualizacion: `${todayKey} 11:45:00`,
        tipoFalla: 'Corte eléctrico',
        olt: 'HUB-BLUESKY',
        observacion: 'Falla eléctrica',
        observacionActualizacion: 'Restablecido',
        timestamp: `${todayKey}T11:45:00-04:00`,
        tipoRegistro: 'FINALIZACION',
      },
    ]);

    initCierreView();
    prepareCierre();

    const listHtml = mockDoc.getElementById('cList').innerHTML;
    assert.ok(listHtml.includes(`Inicio: ${todayDmy} 08:15`));
    assert.ok(listHtml.includes(`Inicio: ${prevDmy} 22:00 · Actualización: ${todayDmy} 10:20`));
    assert.ok(listHtml.includes(`Inicio: ${todayDmy} 11:00 · Finalización: ${todayDmy} 11:45`));

    const preview = mockDoc.getElementById('cPrev').textContent;
    assert.ok(preview.includes(`🔹 Inicio: ${todayDmy} 08:15`));
    assert.ok(preview.includes(`🔹 Inicio: ${prevDmy} 22:00\n🔹 Actualización: ${todayDmy} 10:20`));
    assert.ok(preview.includes(`🔹 Inicio: ${todayDmy} 11:00\n🔹 Finalización: ${todayDmy} 11:45`));
  });
});

describe('main.js catalog loading, incremental sync, and full resync', () => {
  beforeEach(resetTestEnv);

  it('loads catalogs with cache fallback and syncs incrementally with full resync when needed', async () => {
    setCatalogs({
      analistas: [{ id: 1, nombre: 'Cache Analista' }],
      tiposFalla: [{ id: 2, descripcion: 'Cache Falla' }],
      equipos: [{ id: 3, descripcion: 'HUB-CACHE' }],
    });

    globalThis.fetch = async () => {
      throw new Error('Network offline');
    };
    await loadCatalogsFromApi();
    assert.deepEqual(
      mockDoc.getElementById('nAna').options.map((o) => o.value),
      ['', 'Cache Analista', 'S/A']
    );

    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(url);
      if (url.startsWith('api/catalogs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: {
              analistas: [{ id: 1, nombre: 'API Analista' }],
              tiposFalla: [{ id: 2, descripcion: 'API Falla' }],
              equipos: [{ id: 3, descripcion: 'HUB-API' }],
            },
          }),
        };
      }
      if (url.includes('since_id=5')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: [],
            maxId: 5,
            totalCount: 0, // forces needsFullResync
          }),
        };
      }
      if (url.startsWith('api/registros')) {
        // Full fetch after reset vs initial full fetch
        const isResync = requestedUrls.filter((u) => u.startsWith('api/registros')).length > 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: isResync
              ? []
              : [
                  {
                    dbId: 5,
                    id: 'EV-I-0000005',
                    estado: 'INICIO',
                    fecha: '2026-12-08',
                    hora: '10:00',
                    tipoFalla: 'API Falla',
                    olt: 'HUB-API',
                    observacion: 'Inicial',
                    timestamp: '2026-12-08T10:00:00-04:00',
                  },
                ],
            maxId: isResync ? 0 : 5,
            totalCount: isResync ? 0 : 1,
          }),
        };
      }
      if (url.startsWith('api/noc/ordenes')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: [],
            totalCount: 0,
            returnedCount: 0,
            truncated: false,
            fetchedAt: '2026-12-11T18:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/adminolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            olts: [],
            hubOnus: [],
            excludedCount: 0,
            fetchedAt: '2026-12-12T16:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/smartolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            hasData: false,
            stale: true,
            ageSeconds: null,
            agentHealth: { status: 'unknown' },
            data: null,
            collectedAt: null,
            receivedAt: null,
          }),
        };
      }
      if (url.startsWith('api/push/public-key')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    await loadCatalogsFromApi();
    assert.deepEqual(
      mockDoc.getElementById('nAna').options.map((o) => o.value),
      ['', 'API Analista', 'S/A']
    );

    // Full sync because store.lastDbId === 0 (must NOT trigger banner or ticket toast notifications)
    await sync(false);
    assert.equal(store.lastDbId, 5);
    assert.equal(store.rows.length, 1);
    assert.equal(mockDoc.getElementById('banner').classList.contains('show'), false);
    assert.doesNotMatch(mockDoc.getElementById('toast').innerHTML, /ticket generado/);

    // Incremental sync detects totalCount mismatch -> triggers full resync
    await sync(false);
    assert.ok(requestedUrls.some((u) => u.includes('since_id=5')));
    assert.equal(store.lastDbId, 0);
    assert.equal(store.rows.length, 0);

    // Bootstrap hydrates cached state and schedules polling
    requestedUrls.length = 0;
    loginWithPin('wave2026', { storage: memorySessionStorage });
    bootstrap();
    assert.equal(POLL_INTERVAL_MS, 300000);
    assert.deepEqual(
      intervalCalls.map((c) => c.ms),
      [POLL_INTERVAL_MS, NOC_POLL_INTERVAL_MS, ADMINOLT_POLL_INTERVAL_MS, SMARTOLT_POLL_INTERVAL_MS]
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Concurrent sync guard drops overlapping polling call while in-flight
    let resolveSlowFetch;
    let slowCount = 0;
    globalThis.fetch = () => {
      slowCount += 1;
      return new Promise((resolve) => {
        resolveSlowFetch = () =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              data: [],
              maxId: store.lastDbId,
              totalCount: store.rows.length,
            }),
          });
      });
    };

    const p1 = sync(false);
    const p2 = sync(false);
    assert.equal(slowCount, 1);
    resolveSlowFetch();
    await Promise.all([p1, p2]);
    assert.equal(slowCount, 1);
  });

  it('syncs registros on Registros-backed tab navigation and #btnTopNew open, without double-fetching at bootstrap', async () => {
    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(url);
      if (url.startsWith('api/catalogs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: { analistas: [], tiposFalla: [], equipos: [] } }),
        };
      }
      if (url.startsWith('api/registros')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: [], maxId: 5, totalCount: 0 }),
        };
      }
      if (url.startsWith('api/cierres')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: [], migrationRequired: false }),
        };
      }
      if (url.startsWith('api/noc/ordenes')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: [],
            totalCount: 0,
            returnedCount: 0,
            truncated: false,
            fetchedAt: '2026-12-14T13:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/adminolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            olts: [],
            hubOnus: [],
            excludedCount: 0,
            fetchedAt: '2026-12-14T13:00:00.000Z',
            fromCache: false,
          }),
        };
      }
      if (url.startsWith('api/smartolt/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            hasData: false,
            stale: true,
            ageSeconds: null,
            agentHealth: { status: 'unknown' },
            data: null,
            collectedAt: null,
            receivedAt: null,
          }),
        };
      }
      if (url.startsWith('api/push/public-key')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const countRegistros = () => requestedUrls.filter((u) => u.startsWith('api/registros')).length;

    loginWithPin('wave2026', { storage: memorySessionStorage });
    bootstrap();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(countRegistros(), 1);

    // Opening #registerModal via #btnTopNew triggers a registros sync
    await mockDoc.getElementById('btnTopNew').click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(mockDoc.getElementById('registerModal').classList.contains('show'), true);
    assert.equal(countRegistros(), 2);

    // Navigating to ticket, live, cierre, export triggers a registros sync each time
    const navButtons = mockDoc.querySelectorAll('[data-go]');
    for (const page of ['ticket', 'live', 'cierre', 'export']) {
      const before = countRegistros();
      const btn = navButtons.find((b) => b.dataset.go === page);
      assert.ok(btn, `Expected nav button for ${page}`);
      await btn.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(countRegistros(), before + 1, `Expected registros sync when opening ${page}`);
    }

    // Navigating to noc does NOT trigger an extra registros sync
    const beforeNoc = countRegistros();
    const nocBtn = navButtons.find((b) => b.dataset.go === 'noc');
    await nocBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(countRegistros(), beforeNoc);
  });
});

describe('gestionView catalog management CRUD', () => {
  beforeEach(resetTestEnv);

  it('switches tabs, updates counts, and filters items by search query', async () => {
    setCatalogs({
      analistas: [
        { id: 1, nombre: 'Andrés Rodríguez' },
        { id: 2, nombre: 'David Moro' },
      ],
      equipos: [{ id: 10, descripcion: 'HUB-CARUPANO' }],
      tiposFalla: [
        { id: 20, descripcion: 'Avería de Red' },
        { id: 21, descripcion: 'LOS Total-OLT' },
        { id: 22, descripcion: 'Falla eléctrica en el HUB' },
      ],
    });

    initGestionView();
    assert.equal(getActiveGestionTab(), 'analistas');
    assert.equal(mockDoc.querySelectorAll('#gTabs [data-gcount]')[0].textContent, '2');
    assert.equal(mockDoc.querySelectorAll('#gTabs [data-gcount]')[1].textContent, '1');
    assert.equal(mockDoc.querySelectorAll('#gTabs [data-gcount]')[2].textContent, '3');
    assert.equal(mockDoc.querySelectorAll('#gList .gestion-row').length, 2);

    // Search filters accent-insensitively
    mockDoc.getElementById('gSearch').value = 'andres';
    await mockDoc.getElementById('gSearch').dispatchEvent('input');
    assert.equal(mockDoc.querySelectorAll('#gList .gestion-row').length, 1);
    assert.equal(
      mockDoc.querySelectorAll('#gList .gestion-label')[0].textContent,
      'Andrés Rodríguez'
    );

    // Switch to equipos tab clears search and renders equipment rows
    const equiposTab = mockDoc.querySelectorAll('#gTabs [data-g-tab]')[1];
    await mockDoc.getElementById('gTabs').dispatchEvent({ type: 'click', target: equiposTab });
    assert.equal(getActiveGestionTab(), 'equipos');
    assert.equal(mockDoc.getElementById('gSearch').value, '');
    assert.equal(mockDoc.getElementById('gSectionTitle').textContent, 'Equipos (HUB / OLT)');
    assert.equal(mockDoc.querySelectorAll('#gList .gestion-row').length, 1);
    assert.match(mockDoc.getElementById('gList').innerHTML, /HUBS/);

    // Switch to tipos-falla tab
    const tiposTab = mockDoc.querySelectorAll('#gTabs [data-g-tab]')[2];
    await mockDoc.getElementById('gTabs').dispatchEvent({ type: 'click', target: tiposTab });
    assert.equal(getActiveGestionTab(), 'tipos-falla');
    assert.equal(mockDoc.querySelectorAll('#gList .gestion-row').length, 3);
  });

  it('opens add modal card from #btnGestionAdd, creates items, edits via modal, and deletes catalog items', async () => {
    setCatalogs({
      analistas: [{ id: 1, nombre: 'David Moro' }],
      equipos: [{ id: 10, descripcion: 'HUB-CARUPANO' }],
      tiposFalla: [{ id: 20, descripcion: 'Avería de Red' }],
    });

    const mutations = [];
    initGestionView({
      onCatalogMutated: async (opts) => {
        mutations.push(opts);
        renderGestionView();
      },
    });

    // Clicking Agregar opens #gestionAddModal for active tab ('analistas') and clears stale draft
    mockDoc.getElementById('gNewValue').value = 'Borrador viejo';
    await mockDoc.getElementById('btnGestionAdd').click();
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));
    assert.equal(mockDoc.getElementById('gNewType').value, 'analistas');
    assert.equal(mockDoc.getElementById('gNewTitle').textContent, 'Agregar analista');
    assert.equal(mockDoc.getElementById('gNewSubtitle').textContent, 'Catálogo: Analistas');
    assert.equal(mockDoc.getElementById('gNewSubmitLabel').textContent, 'Guardar analista');
    assert.equal(mockDoc.getElementById('gNewValue').value, '');

    // Empty input blocks creation with toast and keeps modal open
    mockDoc.getElementById('gNewValue').value = '   ';
    await mockDoc.getElementById('btnGestionSaveNew').click();
    assert.match(mockDoc.getElementById('toast').innerHTML, /Ingresa un nombre/);
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));

    // Create analista (POST /catalogs/analistas) from add modal
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
      if (opts.method === 'POST' && url.endsWith('/analistas')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            ok: true,
            data: { id: 2, nombre: 'Lucía Silva', nivel: null },
          }),
        };
      }
      if (opts.method === 'POST' && url.endsWith('/equipos')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            ok: true,
            data: { id: 11, descripcion: 'HUB-NUEVO-SUR' },
          }),
        };
      }
      if (opts.method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: { id: 10, descripcion: 'HUB-CARUPANO-NORTE' },
          }),
        };
      }
      if (opts.method === 'DELETE') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, id: 20, deleted: true }),
        };
      }
      throw new Error(`Unexpected call ${opts.method} ${url}`);
    };

    mockDoc.getElementById('gNewValue').value = 'Lucía Silva';
    await mockDoc.getElementById('btnGestionSaveNew').click();
    assert.equal(calls[0].url, 'api/catalogs/analistas');
    assert.equal(calls[0].opts.method, 'POST');
    assert.deepEqual(calls[0].body, { nombre: 'Lucía Silva' });
    assert.equal(mockDoc.getElementById('gNewValue').value, '');
    assert.deepEqual(mutations[0], { shouldResyncRows: false });
    assert.equal(mockDoc.getElementById('gestionAddModal').classList.contains('show'), false);

    // Reopen add modal, switch #gNewType to 'equipos' before saving -> uses { descripcion }, maxLength 150, updates activeTab
    await mockDoc.getElementById('btnGestionAdd').click();
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));
    mockDoc.getElementById('gNewType').value = 'equipos';
    await mockDoc.getElementById('gNewType').dispatchEvent('change');
    assert.equal(mockDoc.getElementById('gNewTitle').textContent, 'Agregar equipo');
    assert.equal(mockDoc.getElementById('gNewLabel').textContent, 'Descripción');
    assert.equal(mockDoc.getElementById('gNewSubmitLabel').textContent, 'Guardar equipo');
    assert.equal(mockDoc.getElementById('gNewValue').maxLength, 150);

    mockDoc.getElementById('gNewValue').value = 'HUB-NUEVO-SUR';
    await mockDoc.getElementById('btnGestionSaveNew').click();
    assert.equal(calls[1].url, 'api/catalogs/equipos');
    assert.deepEqual(calls[1].body, { descripcion: 'HUB-NUEVO-SUR' });
    assert.equal(getActiveGestionTab(), 'equipos');
    assert.equal(mockDoc.getElementById('gestionAddModal').classList.contains('show'), false);

    // Cancel and close button close #gestionAddModal, backdrop click keeps it open; reopening resets #gNewValue
    openGestionAddModal('analistas');
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));
    mockDoc.getElementById('gNewValue').value = 'Sin guardar';
    await mockDoc.getElementById('btnGestionCancelNew').click();
    assert.equal(mockDoc.getElementById('gestionAddModal').classList.contains('show'), false);

    openGestionAddModal('analistas');
    await mockDoc.getElementById('btnCloseGestionAddModal').click();
    assert.equal(mockDoc.getElementById('gestionAddModal').classList.contains('show'), false);

    openGestionAddModal('analistas');
    const addModalEl = mockDoc.getElementById('gestionAddModal');
    await addModalEl.dispatchEvent({ type: 'click', target: addModalEl });
    assert.equal(addModalEl.classList.contains('show'), true);
    closeGestionAddModal();
    assert.equal(addModalEl.classList.contains('show'), false);

    await mockDoc.getElementById('btnGestionAdd').click();
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));
    assert.equal(mockDoc.getElementById('gNewValue').value, '');
    closeGestionAddModal();

    // Edit via modal on equipos
    const equiposTab = mockDoc.querySelectorAll('#gTabs [data-g-tab]')[1];
    await mockDoc.getElementById('gTabs').dispatchEvent({ type: 'click', target: equiposTab });
    const editBtn = mockDoc.querySelectorAll('#gList [data-gestion-edit]')[0];
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: editBtn });

    assert.ok(mockDoc.getElementById('gestionModal').classList.contains('show'));
    assert.equal(mockDoc.getElementById('gmValue').value, 'HUB-CARUPANO');

    // Unchanged value closes modal without API call
    await mockDoc.getElementById('btnGuardarGestion').click();
    assert.equal(mockDoc.getElementById('gestionModal').classList.contains('show'), false);
    assert.equal(calls.length, 2);

    // Changed value submits PUT /catalogs/equipos/10
    openGestionEditModal('equipos', 10);
    mockDoc.getElementById('gmValue').value = 'HUB-CARUPANO-NORTE';
    await mockDoc.getElementById('btnGuardarGestion').click();
    assert.equal(calls[2].url, 'api/catalogs/equipos/10');
    assert.equal(calls[2].opts.method, 'PUT');
    assert.deepEqual(calls[2].body, { descripcion: 'HUB-CARUPANO-NORTE' });
    assert.equal(mockDoc.getElementById('gestionModal').classList.contains('show'), false);
    assert.deepEqual(mutations[2], { shouldResyncRows: true });

    // Switch to tipos-falla, test cancel delete and confirm delete
    const tiposTab = mockDoc.querySelectorAll('#gTabs [data-g-tab]')[2];
    await mockDoc.getElementById('gTabs').dispatchEvent({ type: 'click', target: tiposTab });
    const delBtn = mockDoc.querySelectorAll('#gList [data-gestion-delete]')[0];

    globalThis.confirm = () => false;
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: delBtn });
    assert.equal(calls.length, 3);

    globalThis.confirm = () => true;
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: delBtn });
    assert.equal(calls[3].url, 'api/catalogs/tipos-falla/20');
    assert.equal(calls[3].opts.method, 'DELETE');
    assert.deepEqual(mutations[3], { shouldResyncRows: true });

    // Backdrop click does NOT close #gestionModal, explicit close button does
    openGestionEditModal('equipos', 10);
    const editModalEl = mockDoc.getElementById('gestionModal');
    assert.equal(editModalEl.classList.contains('show'), true);
    await editModalEl.dispatchEvent({ type: 'click', target: editModalEl });
    assert.equal(editModalEl.classList.contains('show'), true);
    await mockDoc.getElementById('btnCloseGestionModal').click();
    assert.equal(editModalEl.classList.contains('show'), false);
  });

  it('shows server error toast on 409 duplicate or 400 validation error and stays in add modal', async () => {
    setCatalogs({
      analistas: [{ id: 1, nombre: 'David Moro' }],
      equipos: [],
      tiposFalla: [],
    });
    applySyncedRows([
      {
        dbId: 901,
        id: 'EV-I-0000901',
        estado: 'INICIO',
        fecha: '2026-11-28',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Noviembre',
      },
    ]);

    initGestionView();
    openGestionAddModal('analistas');

    globalThis.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        code: 'DUPLICATE_CATALOG_ITEM',
        error: 'Ya existe un analista con ese nombre',
      }),
    });

    mockDoc.getElementById('gNewValue').value = 'David Moro';
    await mockDoc.getElementById('btnGestionSaveNew').click();
    assert.match(
      mockDoc.getElementById('toast').innerHTML,
      /Ya existe un analista con ese nombre/
    );
    assert.equal(mockDoc.getElementById('gNewValue').value, 'David Moro');
    assert.ok(mockDoc.getElementById('gestionAddModal').classList.contains('show'));
    closeGestionAddModal();
  });
});

describe('monthly filters across Vista General, Tickets, and Exportar Datos', () => {
  beforeEach(resetTestEnv);

  it('filters Vista General by current month by default, handles empty current month, and switches months cleanly', async () => {
    const currentMonth = getLocalMonthKey();
    const prevMonth = currentMonth === '2026-10' ? '2026-09' : '2026-10';
    const currentDate = `${currentMonth}-05`;
    const prevDate = `${prevMonth}-18`;

    initLiveView({
      onOpenSheet: () => {},
      onOpenTicket: () => {},
      onGoToTickets: () => {},
    });

    // Empty current month with only prior month event -> still selects current month with 0 KPIs
    applySyncedRows([
      {
        dbId: 10,
        id: 'EV-I-0000010',
        estado: 'INICIO',
        fecha: prevDate,
        hora: '09:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Evento anterior',
        timestamp: `${prevDate}T09:00:00-04:00`,
      },
    ]);
    renderLiveList();

    assert.equal(mockDoc.getElementById('liveMonth').value, currentMonth);
    assert.equal(mockDoc.querySelectorAll('#chips [data-count-for]')[0].textContent, '0');
    assert.match(mockDoc.getElementById('list').innerHTML, /Sin eventos para mostrar/);
    assert.match(mockDoc.getElementById('listSubtitle').textContent, new RegExp(formatMonthLabel(currentMonth)));

    // Add an event in current month -> shows only current month by default
    applySyncedRows([
      {
        dbId: 10,
        id: 'EV-I-0000010',
        estado: 'INICIO',
        fecha: prevDate,
        hora: '09:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Evento anterior',
        timestamp: `${prevDate}T09:00:00-04:00`,
      },
      {
        dbId: 11,
        id: 'EV-I-0000011',
        estado: 'INICIO',
        fecha: currentDate,
        hora: '10:00',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        observacion: 'Evento actual',
        timestamp: `${currentDate}T10:00:00-04:00`,
      },
    ]);
    renderLiveList();

    assert.equal(mockDoc.querySelectorAll('#chips [data-count-for]')[0].textContent, '1');
    assert.match(mockDoc.getElementById('list').innerHTML, /EV-I-0000011/);
    assert.doesNotMatch(mockDoc.getElementById('list').innerHTML, /EV-I-0000010/);

    // Switch #liveMonth to prevMonth
    mockDoc.getElementById('liveMonth').value = prevMonth;
    await mockDoc.getElementById('liveMonth').dispatchEvent('change');
    assert.equal(store.liveMonth, prevMonth);
    assert.match(mockDoc.getElementById('list').innerHTML, /EV-I-0000010/);
    assert.doesNotMatch(mockDoc.getElementById('list').innerHTML, /EV-I-0000011/);

    // Switch #liveMonth to '' (Todos los meses)
    mockDoc.getElementById('liveMonth').value = '';
    await mockDoc.getElementById('liveMonth').dispatchEvent('change');
    assert.equal(mockDoc.querySelectorAll('#chips [data-count-for]')[0].textContent, '2');
    assert.match(mockDoc.getElementById('list').innerHTML, /EV-I-0000010/);
    assert.match(mockDoc.getElementById('list').innerHTML, /EV-I-0000011/);
  });

  it('unifies date and monthly filters in #tPeriod and updates #tChips counts cleanly', async () => {
    const currentMonth = getLocalMonthKey();
    const prevMonth = currentMonth === '2026-10' ? '2026-09' : '2026-10';
    const todayIso = `${currentMonth}-11`;
    const prevDate = `${prevMonth}-14`;

    initTicketView();
    applySyncedRows([
      {
        dbId: 20,
        id: 'EV-I-0000020',
        estado: 'INICIO',
        fecha: prevDate,
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Previo',
        timestamp: `${prevDate}T08:00:00-04:00`,
      },
      {
        dbId: 21,
        id: 'EV-I-0000021',
        estado: 'FINALIZACION',
        fecha: todayIso,
        hora: '09:00',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        observacion: 'Actual',
        timestamp: new Date().toISOString(),
      },
    ]);
    renderTicketTable();

    assert.equal(mockDoc.getElementById('tPeriod').value, '');
    assert.deepEqual(
      mockDoc.getElementById('tPeriod').options.map((o) => o.value),
      ['', 'today', '7d', currentMonth, prevMonth]
    );
    assert.equal(mockDoc.querySelectorAll('#tChips [data-tcount]')[0].textContent, '2');

    // Selecting a previous month filters #tTable, updates #tChips counts, and survives re-renders
    mockDoc.getElementById('tPeriod').value = prevMonth;
    await mockDoc.getElementById('tPeriod').dispatchEvent('change');
    assert.equal(mockDoc.getElementById('tPeriod').value, prevMonth);
    assert.equal(mockDoc.querySelectorAll('#tChips [data-tcount]')[0].textContent, '1');
    assert.match(mockDoc.getElementById('tTable').innerHTML, /EV-I-0000020/);
    assert.doesNotMatch(mockDoc.getElementById('tTable').innerHTML, /EV-I-0000021/);

    renderTicketTable();
    assert.equal(mockDoc.getElementById('tPeriod').value, prevMonth);

    // Selecting 'today' updates #tChips counts to 1 and shows today's event
    mockDoc.getElementById('tPeriod').value = 'today';
    await mockDoc.getElementById('tPeriod').dispatchEvent('change');
    assert.equal(mockDoc.getElementById('tPeriod').value, 'today');
    assert.equal(mockDoc.querySelectorAll('#tChips [data-tcount]')[0].textContent, '1');
    assert.match(mockDoc.getElementById('tTable').innerHTML, /EV-I-0000021/);
    assert.doesNotMatch(mockDoc.getElementById('tTable').innerHTML, /EV-I-0000020/);

    // Resetting to '' restores all events and counts
    mockDoc.getElementById('tPeriod').value = '';
    await mockDoc.getElementById('tPeriod').dispatchEvent('change');
    assert.equal(mockDoc.querySelectorAll('#tChips [data-tcount]')[0].textContent, '2');
  });

  it('filters Exportar Datos summary by month', async () => {
    const currentMonth = getLocalMonthKey();
    const prevMonth = currentMonth === '2026-10' ? '2026-09' : '2026-10';
    const prevDate = `${prevMonth}-10`;
    const curDate = `${currentMonth}-03`;

    applySyncedRows([
      {
        dbId: 30,
        id: 'EV-I-0000030',
        estado: 'INICIO',
        fecha: prevDate,
        hora: '08:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Previo',
        timestamp: `${prevDate}T08:00:00-04:00`,
      },
      {
        dbId: 31,
        id: 'EV-I-0000031',
        estado: 'INICIO',
        fecha: curDate,
        hora: '09:00',
        tipoFalla: 'Afectación OLT',
        olt: 'OLT6-ZONA1',
        observacion: 'Actual',
        timestamp: `${curDate}T09:00:00-04:00`,
      },
    ]);

    initExportView();
    assert.equal(mockDoc.getElementById('eMonth').value, '');
    assert.match(mockDoc.getElementById('eSummary').textContent, /^2 evento\(s\) consolidado\(s\)/);

    mockDoc.getElementById('eMonth').value = prevMonth;
    await mockDoc.getElementById('eMonth').dispatchEvent('change');
    assert.match(mockDoc.getElementById('eSummary').textContent, /^1 evento\(s\) consolidado\(s\)/);
    assert.match(mockDoc.getElementById('eSummary').textContent, new RegExp(formatMonthLabel(prevMonth)));
  });

  it('exports cierres in CSV and JSON from Exportar Datos filtered by month (#eCierreMonth) or specific date (#eCierreDate)', async () => {
    applySyncedRows([
      {
        dbId: 901,
        id: 'EV-I-0000901',
        estado: 'INICIO',
        fecha: '2026-11-28',
        hora: '10:00',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
        observacion: 'Noviembre',
      },
    ]);

    initExportView();

    assert.equal(
      mockDoc.getElementById('eCierreSummary').textContent,
      'Todos los cierres de jornada guardados listos para descargar.'
    );

    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      fetchedUrls.push(url);
      if (url.includes('month=2026-11')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            storage: 'kv-json',
            data: [
              {
                id: 'cierre-nov',
                turno: 'Diurno',
                fecha: '28/11/2026',
                fechaIso: '2026-11-28',
                hora: '18:00:00',
                analistaNombre: 'David Moro',
                proveedor: 'N/D',
                antenas: 'Sin novedad',
                adicional: 'Sin novedad',
                resumen: { totalEventos: 2, activos: 1, finalizados: 1 },
                mensajeCompleto: 'CIERRE NOVIEMBRE',
                createdAt: '2026-11-28T18:00:00.000Z',
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          storage: 'kv-json',
          data: [
            {
              id: 'cierre-dic-10',
              turno: 'Diurno',
              fecha: '10/12/2026',
              fechaIso: '2026-12-10',
              hora: '18:00:00',
              mensajeCompleto: 'CIERRE 10 DIC',
            },
            {
              id: 'cierre-dic-11',
              turno: 'Nocturno',
              fecha: '11/12/2026',
              fechaIso: '2026-12-11',
              hora: '22:00:00',
              mensajeCompleto: 'CIERRE 11 DIC',
            },
          ],
        }),
      };
    };

    const origCreateObjectURL = URL.createObjectURL;
    const origCreateElement = mockDoc.createElement;
    let downloadedBlob = null;
    let downloadedAnchor = null;
    URL.createObjectURL = (blob) => {
      downloadedBlob = blob;
      return 'blob:mock-export-cierre-url';
    };
    mockDoc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (tag === 'a') downloadedAnchor = el;
      return el;
    };

    try {
      // 1. Filter by month and download CSV
      mockDoc.getElementById('eCierreDate').value = '';
      mockDoc.getElementById('eCierreMonth').value = '2026-11';
      await mockDoc.getElementById('eCierreMonth').dispatchEvent('change');
      assert.match(mockDoc.getElementById('eCierreSummary').textContent, /Noviembre 2026/);

      await mockDoc.getElementById('btnExportCierresCsv').click();
      assert.match(fetchedUrls[0], /api\/cierres\?limit=200&month=2026-11/);
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-11.csv');
      const novCsv = await downloadedBlob.text();
      assert.ok(novCsv.includes(';Turno;Fecha;'));
      assert.match(novCsv, /cierre-nov;Diurno;28\/11\/2026;2026-11-28;18:00:00;David Moro/);
      assert.match(mockDoc.getElementById('toast').innerHTML, /Exportados 1 cierre\(s\) en CSV/);

      // 2. Filter by specific date and download JSON
      mockDoc.getElementById('eCierreDate').value = '2026-12-11';
      await mockDoc.getElementById('eCierreDate').dispatchEvent('change');
      assert.match(mockDoc.getElementById('eCierreSummary').textContent, /2026-12-11/);

      await mockDoc.getElementById('btnExportCierresJson').click();
      assert.match(fetchedUrls[1], /api\/cierres\?limit=200&month=2026-12/);
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-12-11.json');
      const decJson = JSON.parse(await downloadedBlob.text());
      assert.equal(decJson.date, '2026-12-11');
      assert.equal(decJson.count, 1);
      assert.equal(decJson.cierres[0].id, 'cierre-dic-11');
      assert.match(mockDoc.getElementById('toast').innerHTML, /Exportados 1 cierre\(s\) en JSON/);

      // 3. Export cierres in native Excel (.xlsx)
      await mockDoc.getElementById('btnExportCierresExcel').click();
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-12-11.xlsx');
      assert.equal(
        downloadedBlob.type,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      const cierreXlsxBytes = new Uint8Array(await downloadedBlob.arrayBuffer());
      assert.equal(cierreXlsxBytes[0], 0x50);
      assert.equal(cierreXlsxBytes[1], 0x4b);
      assert.match(mockDoc.getElementById('toast').innerHTML, /Exportados 1 cierre\(s\) en Excel \(\.xlsx\)/);

      // 4. Export incidentes in native Excel (.xlsx)
      mockDoc.getElementById('eScope').value = 'consolidated';
      mockDoc.getElementById('eStatus').value = '';
      mockDoc.getElementById('eMonth').value = '';
      await mockDoc.getElementById('btnExportExcel').click();
      assert.match(downloadedAnchor?.download, /^noc-wave-fallas-consolidado-.*\.xlsx$/);
      assert.equal(
        downloadedBlob.type,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      const repXlsxBytes = new Uint8Array(await downloadedBlob.arrayBuffer());
      assert.equal(repXlsxBytes[0], 0x50);
      assert.equal(repXlsxBytes[1], 0x4b);
      assert.match(mockDoc.getElementById('toast').innerHTML, /Exportados 1 registro\(s\) en Excel \(\.xlsx\)/);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      mockDoc.createElement = origCreateElement;
    }
  });

  it('end-to-end: saves a Cierre de jornada to real D1+KV backend and exports it in Excel (.xlsx), CSV, and JSON', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const kv = createKvMock();
    const env = { DB: db, CIERRES_KV: kv, CORS_ALLOWED_ORIGINS: '*' };

    const origCreateObjectURL = URL.createObjectURL;
    const origCreateElement = mockDoc.createElement;
    let downloadedBlob = null;
    let downloadedAnchor = null;

    URL.createObjectURL = (blob) => {
      downloadedBlob = blob;
      return 'blob:e2e-cierre-export';
    };
    mockDoc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (tag === 'a') downloadedAnchor = el;
      return el;
    };

    try {
      globalThis.fetch = async (url, opts = {}) => {
        const reqUrl = /^https?:\/\//i.test(String(url))
          ? String(url)
          : `https://noc.local/${String(url).replace(/^\/+/, '')}`;
        return worker.fetch(new Request(reqUrl, opts), env);
      };

      const today = new Date();
      const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const todayMonth = todayIso.slice(0, 7);

      applySyncedRows([
        {
          dbId: 101,
          id: 'EV-I-0000101',
          estado: 'INICIO',
          fecha: todayIso,
          hora: '09:00',
          tipoFalla: 'Avería de Red',
          olt: 'HUB-CARUPANO',
          usuarios: 12,
          observacion: 'Corte activo',
          timestamp: `${todayIso}T09:00:00-04:00`,
          tipoRegistro: 'INICIO',
        },
        {
          dbId: 102,
          id: 'EV-F-0000102',
          estado: 'FINALIZACION',
          fecha: todayIso,
          hora: '10:00',
          horaAccion: '11:30',
          fechaActualizacion: `${todayIso} 11:30:00`,
          tipoFalla: 'Afectación OLT',
          olt: 'OLT6-ZONA1',
          usuarios: 8,
          observacion: 'Restablecido',
          timestamp: `${todayIso}T11:30:00-04:00`,
          tipoRegistro: 'FINALIZACION',
        },
      ]);

      initCierreView({
        onSaved: () => {
          void refreshCierresAvailability();
        },
      });
      initExportView();
      prepareCierre();

      mockDoc.getElementById('cTurno').value = 'Diurno';
      mockDoc.getElementById('cFecha').value = '13/12/2026';
      mockDoc.getElementById('cHora').value = '18:30:00';
      mockDoc.getElementById('cAna').value = 'David Moro';
      mockDoc.getElementById('cProv').value = 'Inter sin fallas';
      mockDoc.getElementById('cAnt').value = 'Sin novedad';
      mockDoc.getElementById('cAdd').value = 'Validación E2E';

      await mockDoc.getElementById('btnGuardarCierre').click();
      assert.match(mockDoc.getElementById('toast').innerHTML, /Reporte de cierre guardado correctamente/);

      // 1. Verify row is genuinely persisted in SQLite D1 AND KV JSON
      const dbRows = (await db.prepare('SELECT * FROM cierres_jornada').all()).results;
      assert.equal(dbRows.length, 1);
      const savedRow = dbRows[0];
      assert.equal(savedRow.turno, 'Diurno');
      assert.equal(savedRow.fecha, '13/12/2026');
      assert.equal(savedRow.fecha_iso, '2026-12-13');
      assert.equal(savedRow.analista_nombre, 'David Moro');
      assert.equal(savedRow.proveedor, 'Inter sin fallas');
      assert.equal(savedRow.adicional, 'Validación E2E');
      assert.equal(savedRow.total_eventos, 2);
      assert.equal(savedRow.activos, 1);
      assert.equal(savedRow.finalizados, 1);

      const kvDoc = JSON.parse(await kv.get('cierres_jornada.json'));
      assert.equal(kvDoc.cierres.length, 1);
      assert.equal(kvDoc.cierres[0].id, savedRow.id);

      // 2. Refresh Export view availability and confirm live summary updates
      await refreshCierresAvailability();
      assert.match(
        mockDoc.getElementById('eCierreSummary').textContent,
        /^1 cierre\(s\) de jornada guardado\(s\) listo\(s\) para descargar\.$/
      );

      // Filter by the saved month/date and ensure it matches
      mockDoc.getElementById('eCierreMonth').value = '2026-12';
      mockDoc.getElementById('eCierreDate').value = '2026-12-13';
      await mockDoc.getElementById('eCierreDate').dispatchEvent('change');
      assert.match(
        mockDoc.getElementById('eCierreSummary').textContent,
        /^1 cierre\(s\) de jornada encontrado\(s\) para la fecha 2026-12-13/
      );

      // 3. Export Excel (.xlsx) and inspect xl/sharedStrings.xml inside the ZIP
      await mockDoc.getElementById('btnExportCierresExcel').click();
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-12-13.xlsx');
      const xlsxBytes = new Uint8Array(await downloadedBlob.arrayBuffer());
      assert.equal(xlsxBytes[0], 0x50);
      assert.equal(xlsxBytes[1], 0x4b);

      const decoder = new TextDecoder('utf-8');
      const dv = new DataView(xlsxBytes.buffer, xlsxBytes.byteOffset, xlsxBytes.byteLength);
      let offset = 0;
      let sharedStringsXml = '';
      while (offset + 4 <= xlsxBytes.length && dv.getUint32(offset, true) === 0x04034b50) {
        const size = dv.getUint32(offset + 18, true);
        const nameLen = dv.getUint16(offset + 26, true);
        const extraLen = dv.getUint16(offset + 28, true);
        const name = decoder.decode(xlsxBytes.subarray(offset + 30, offset + 30 + nameLen));
        const dataStart = offset + 30 + nameLen + extraLen;
        if (name === 'xl/sharedStrings.xml') {
          sharedStringsXml = decoder.decode(xlsxBytes.subarray(dataStart, dataStart + size));
        }
        offset = dataStart + size;
      }
      assert.ok(sharedStringsXml.includes(savedRow.id));
      assert.ok(sharedStringsXml.includes('David Moro'));
      assert.ok(sharedStringsXml.includes('Inter sin fallas'));
      assert.ok(sharedStringsXml.includes('Validación E2E'));
      assert.ok(sharedStringsXml.includes('EV-I-0000101'));

      // 4. Export CSV
      await mockDoc.getElementById('btnExportCierresCsv').click();
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-12-13.csv');
      const csvText = await downloadedBlob.text();
      assert.ok(csvText.includes(savedRow.id));
      assert.ok(csvText.includes('Inter sin fallas'));
      assert.ok(csvText.includes(';2;1;1;'));

      // 5. Export JSON
      await mockDoc.getElementById('btnExportCierresJson').click();
      assert.equal(downloadedAnchor?.download, 'cierres_jornada_2026-12-13.json');
      const jsonObj = JSON.parse(await downloadedBlob.text());
      assert.equal(jsonObj.count, 1);
      assert.equal(jsonObj.cierres[0].id, savedRow.id);
      assert.equal(jsonObj.cierres[0].mensajeCompleto, savedRow.mensaje_completo);
      assert.ok(todayMonth.length === 7);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      mockDoc.createElement = origCreateElement;
      close();
    }
  });
});

describe('NOC section (SaePlus Asignar/Imprimir Orden)', () => {
  beforeEach(resetTestEnv);

  const MOCK_NOC_ORDERS = [
    {
      idOrden: 'ORD-1',
      nroOrden: 'WM18778',
      nroContrato: 'WM001867',
      cliente: 'Abonado Demo <script>alert(1)</script>',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN DE SERVICIOS',
      detalleTipoOrden: 'SOPORTE L2',
      fechaOrden: '11/12/2026',
      fechaCompromiso: '11/12/2026',
      observacion: 'SOPORTE L1 Y L2 (NOC): Falla de enlace <img src=x onerror=alert(1)>',
      franquicia: 'WAVE MGTA',
      ciudad: 'PORLAMAR',
      sector: 'RAUL LEONI',
      grupoTrabajo: 'Soporte nivel 1',
      razon: '',
      tiempoAtencion: '24 horas',
      tiempoTranscurrido: '4 horas',
      sla: 'danger',
      slaLabel: 'Vencida',
      hasRejections: false,
    },
    {
      idOrden: 'ORD-2',
      nroOrden: 'WM18790',
      nroContrato: 'WM015594',
      cliente: 'Abonado Beta',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN DE RECLAMOS WAVE',
      detalleTipoOrden: 'LOS ROJO',
      fechaOrden: '10/12/2026',
      fechaCompromiso: '10/12/2026',
      observacion: 'SOPORTE L1 Y L2 (NOC): atenuación crítica',
      franquicia: 'WAVE CPNO',
      ciudad: 'CARUPANO',
      sector: 'CENTRO',
      grupoTrabajo: '',
      razon: 'FIBRA ATENUADA',
      tiempoAtencion: '12 horas',
      tiempoTranscurrido: '28 horas',
      sla: 'danger',
      slaLabel: 'Vencida',
      hasRejections: true,
    },
    {
      idOrden: 'ORD-3',
      nroOrden: 'WM18801',
      nroContrato: 'WM020001',
      cliente: 'Abonado Gamma',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN MIGRACION WAVE',
      detalleTipoOrden: 'CAMBIO PLAN',
      fechaOrden: '11/12/2026',
      fechaCompromiso: '12/12/2026',
      observacion: 'Migración programada',
      franquicia: 'WAVE MGTA',
      ciudad: 'PAMPATAR',
      sector: 'COSTA AZUL',
      grupoTrabajo: 'Revisiones NOC',
      razon: '',
      tiempoAtencion: '48 horas',
      tiempoTranscurrido: '10 min',
      sla: 'ok',
      slaLabel: 'Con tiempo',
      hasRejections: false,
    },
    {
      idOrden: 'ORD-EXCLUDED',
      nroOrden: 'WM99999',
      nroContrato: 'WM099999',
      cliente: 'Orden Fuera de Alcance',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN DE SERVICIOS',
      detalleTipoOrden: 'INSTALACION',
      fechaOrden: '11/12/2026',
      fechaCompromiso: '12/12/2026',
      observacion: 'Visita técnica domiciliaria estándar',
      franquicia: 'WAVE MGTA',
      ciudad: 'PORLAMAR',
      sector: 'CONEJEROS',
      grupoTrabajo: 'OPERACIONES',
      razon: '',
      tiempoAtencion: '24 horas',
      tiempoTranscurrido: '3 horas',
      sla: 'ok',
      slaLabel: 'Con tiempo',
      hasRejections: false,
    },
    {
      idOrden: 'ORD-EXCLUDED-OPS-NOC',
      nroOrden: 'WM99998',
      nroContrato: 'WM099998',
      cliente: 'Orden Asignada a Operaciones',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN DE SERVICIOS',
      detalleTipoOrden: 'SOPORTE L2',
      fechaOrden: '11/12/2026',
      fechaCompromiso: '12/12/2026',
      observacion: 'SOPORTE L1 Y L2 (NOC): reasignada a operaciones',
      franquicia: 'WAVE MGTA',
      ciudad: 'PORLAMAR',
      sector: 'CONEJEROS',
      grupoTrabajo: 'OPERACIONES',
      razon: '',
      tiempoAtencion: '24 horas',
      tiempoTranscurrido: '2 horas',
      sla: 'ok',
      slaLabel: 'Con tiempo',
      hasRejections: false,
    },
    {
      idOrden: 'ORD-EXCLUDED-SOPORTE-NOC',
      nroOrden: 'WM99997',
      nroContrato: 'WM099997',
      cliente: 'Orden Soporte NOC Excluida',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN MIGRACION WAVE',
      detalleTipoOrden: 'MIGRACION CDC',
      fechaOrden: '11/12/2026',
      fechaCompromiso: '12/12/2026',
      observacion: 'Escalado a Soporte NOC por migración CDC',
      franquicia: 'WAVE MGTA',
      ciudad: 'PORLAMAR',
      sector: 'CONEJEROS',
      grupoTrabajo: '',
      razon: '',
      tiempoAtencion: '24 horas',
      tiempoTranscurrido: '2 horas',
      sla: 'ok',
      slaLabel: 'Con tiempo',
      hasRejections: false,
    },
  ];

  it('filters NOC scope by group/observation, sorts newest first, swaps Grupo/Ubicación columns, removes /24 horas, and preserves select filters', async () => {
    // Pass oldest-first to verify newest-first sorting in UI
    const unsortedOrders = [
      MOCK_NOC_ORDERS[1],
      MOCK_NOC_ORDERS[0],
      MOCK_NOC_ORDERS[2],
      MOCK_NOC_ORDERS[3],
      MOCK_NOC_ORDERS[4],
      MOCK_NOC_ORDERS[5],
    ];
    initNocView({
      fetchOrdersImpl: async () => ({
        data: unsortedOrders,
        totalCount: unsortedOrders.length,
        returnedCount: unsortedOrders.length,
        truncated: false,
        fetchedAt: '2026-12-11T18:00:00.000Z',
        fromCache: false,
      }),
    });

    const ok = await loadNocOrders();
    assert.equal(ok, true);

    // Excluded orders (OPERACIONES or Soporte NOC) must not be rendered
    const listHtml = mockDoc.getElementById('nocList').innerHTML;
    assert.match(listHtml, /WM18778/);
    assert.match(listHtml, /WM18790/);
    assert.match(listHtml, /WM18801/);
    assert.doesNotMatch(listHtml, /WM99999/);
    assert.doesNotMatch(listHtml, /WM99998/);
    assert.doesNotMatch(listHtml, /WM99997/);

    // Verify newest -> oldest order: WM18801 (11/12, 1h) -> WM18778 (11/12, 4h) -> WM18790 (10/12, 28h)
    const idx18801 = listHtml.indexOf('WM18801');
    const idx18778 = listHtml.indexOf('WM18778');
    const idx18790 = listHtml.indexOf('WM18790');
    assert.ok(idx18801 >= 0 && idx18778 > idx18801 && idx18790 > idx18778, 'Expected newest orders rendered first');

    // Tiempo column must render minutes ("10 min", "240 min", "1680 min") and NOT hours or "/ 24 horas"
    assert.match(listHtml, /10 min/);
    assert.match(listHtml, /240 min/);
    assert.match(listHtml, /1680 min/);
    assert.doesNotMatch(listHtml, /4 horas/);
    assert.doesNotMatch(listHtml, /Por vencer/);
    assert.doesNotMatch(listHtml, /\/\s*24 horas/);
    assert.doesNotMatch(listHtml, /\/\s*12 horas/);
    assert.doesNotMatch(listHtml, /\/\s*48 horas/);

    // Table column 2 is Grupo and column 1 metadata has Ubicación
    assert.match(listHtml, /<span>Grupo<\/span>/);
    assert.doesNotMatch(listHtml, /<span>Ubicación<\/span>/);
    assert.match(listHtml, /<div class="report-node"[^>]*>Soporte nivel 1<\/div>/);
    assert.match(listHtml, /<div class="report-node"[^>]*>Sin asignar<\/div>/);
    assert.match(listHtml, /Ubicación:\s*WAVE MGTA · PORLAMAR · RAUL LEONI/);
    assert.doesNotMatch(listHtml, /<span>Grupo:\s*Soporte nivel 1<\/span>/);

    assert.match(mockDoc.getElementById('nocKpiGrid').innerHTML, /Total/);
    assert.match(mockDoc.getElementById('nocKpiGrid').innerHTML, /Con tiempo/);
    assert.doesNotMatch(mockDoc.getElementById('nocKpiGrid').innerHTML, /Por vencer/);
    assert.match(mockDoc.getElementById('nocKpiGrid').innerHTML, /Vencidas/);

    const countBySla = {};
    for (const el of mockDoc.querySelectorAll('[data-noc-count]')) {
      countBySla[el.dataset.nocCount] = el.textContent;
    }
    assert.deepEqual(countBySla, { '': '3', ok: '1', danger: '2' });

    const franqOpts = mockDoc.getElementById('nocFranq').options.map((o) => o.value);
    assert.deepEqual(franqOpts, ['', 'WAVE CPNO', 'WAVE MGTA']);
    const tipoOpts = mockDoc.getElementById('nocTipo').options.map((o) => o.value);
    assert.deepEqual(tipoOpts, [
      '',
      'ORDEN DE RECLAMOS WAVE',
      'ORDEN DE SERVICIOS',
      'ORDEN MIGRACION WAVE',
    ]);

    mockDoc.getElementById('nocFranq').value = 'WAVE MGTA';
    await mockDoc.getElementById('nocFranq').dispatchEvent('change');
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18778/);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18801/);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /WM18790/);

    // Subsequent sync preserves selected franchise filter
    await loadNocOrders();
    assert.equal(mockDoc.getElementById('nocFranq').value, 'WAVE MGTA');
  });

  it('filters by SLA tab, KPI card, order type, and search query, and escapes XSS in detail modal', async () => {
    initNocView({
      fetchOrdersImpl: async () => ({
        data: MOCK_NOC_ORDERS,
        totalCount: 3,
        returnedCount: 3,
        truncated: false,
        fetchedAt: '2026-12-11T18:00:00.000Z',
        fromCache: false,
      }),
    });
    await loadNocOrders();

    // Filter via KPI card (ok = Con tiempo, < 15 min)
    const okKpi = mockDoc.querySelectorAll('[data-noc-kpi]').find((b) => b.dataset.nocKpi === 'ok');
    await mockDoc.getElementById('nocKpiGrid').dispatchEvent({ type: 'click', target: okKpi });
    assert.match(mockDoc.getElementById('nocSubtitle').textContent, /1 de 3/);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18801/);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /WM18778/);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /WM18790/);

    // Filter via KPI card (danger = Vencidas, >= 15 min)
    const dangerKpi = mockDoc.querySelectorAll('[data-noc-kpi]').find((b) => b.dataset.nocKpi === 'danger');
    await mockDoc.getElementById('nocKpiGrid').dispatchEvent({ type: 'click', target: dangerKpi });
    assert.match(mockDoc.getElementById('nocSubtitle').textContent, /2 de 3/);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18778/);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18790/);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /WM18801/);

    // Clear SLA filter via tab and search
    const allTab = mockDoc.querySelectorAll('[data-noc-sla]').find((b) => b.dataset.nocSla === '');
    await mockDoc.getElementById('nocChips').dispatchEvent({ type: 'click', target: allTab });
    mockDoc.getElementById('nocSearch').value = 'atenuacion';
    await mockDoc.getElementById('nocSearch').dispatchEvent('input');
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18790/);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /WM18778/);

    // XSS escaping in list and detail modal
    mockDoc.getElementById('nocSearch').value = '';
    await mockDoc.getElementById('nocSearch').dispatchEvent('input');
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /<script>/i);
    assert.doesNotMatch(mockDoc.getElementById('nocList').innerHTML, /<img\s/i);

    assert.equal(openNocOrderDetail('ORD-1'), true);
    assert.equal(mockDoc.getElementById('nocDetailModal').classList.contains('show'), true);
    assert.doesNotMatch(mockDoc.getElementById('nocModalMeta').innerHTML, /<script>/i);
    assert.match(mockDoc.getElementById('nocModalMeta').innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(mockDoc.getElementById('nocModalObs').textContent, 'SOPORTE L1 Y L2 (NOC): Falla de enlace <img src=x onerror=alert(1)>');

    // Backdrop click does NOT close #nocDetailModal, explicit close button does
    const nocModalEl = mockDoc.getElementById('nocDetailModal');
    await nocModalEl.dispatchEvent({ type: 'click', target: nocModalEl });
    assert.equal(nocModalEl.classList.contains('show'), true);

    await mockDoc.getElementById('btnCloseNocModal').click();
    assert.equal(nocModalEl.classList.contains('show'), false);
  });

  it('registers 60-second polling interval, prevents overlapping requests, and clears timer on stopNocPolling', async () => {
    let fetchCount = 0;
    let releaseSecond = null;
    initNocView({
      pollIntervalMs: NOC_POLL_INTERVAL_MS,
      fetchOrdersImpl: async () => {
        fetchCount += 1;
        if (fetchCount === 2) {
          await new Promise((resolve) => {
            releaseSecond = resolve;
          });
        }
        return {
          data: MOCK_NOC_ORDERS,
          totalCount: 3,
          returnedCount: 3,
          truncated: false,
          fetchedAt: '2026-12-11T18:00:00.000Z',
          fromCache: false,
        };
      },
    });

    startNocPolling();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCount, 1);

    const nocInterval = intervalCalls.find((c) => c.ms === 60000);
    assert.ok(nocInterval, 'Expected 60000 ms polling interval');

    // Trigger tick while tab is in background (visibilityState === 'hidden') -> must STILL poll
    mockDoc.visibilityState = 'hidden';
    const tickPromise = nocInterval.fn();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCount, 2);

    // Overlapping tick while 2nd fetch is still in flight must be ignored
    await nocInterval.fn();
    assert.equal(fetchCount, 2);

    releaseSecond();
    await tickPromise;
    mockDoc.visibilityState = 'visible';

    stopNocPolling();
    assert.ok(clearedIntervals.includes(nocInterval.id));
  });

  it('renders retry state on initial failure and preserves stale orders with warning banner on background failure', async () => {
    let shouldFail = true;
    initNocView({
      fetchOrdersImpl: async () => {
        if (shouldFail) {
          throw new Error('Credenciales de SaePlus no configuradas');
        }
        return {
          data: MOCK_NOC_ORDERS,
          totalCount: 3,
          returnedCount: 3,
          truncated: false,
          fetchedAt: '2026-12-11T18:00:00.000Z',
          fromCache: false,
        };
      },
    });

    const firstOk = await loadNocOrders();
    assert.equal(firstOk, false);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /data-action="noc-retry"/);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /Credenciales de SaePlus no configuradas/);

    // Now succeed
    shouldFail = false;
    const retryBtn = mockDoc.getElementById('nocList').querySelector('[data-action]');
    await mockDoc.getElementById('nocList').dispatchEvent({ type: 'click', target: retryBtn });
    await new Promise((r) => setTimeout(r, 0));
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18778/);

    // Now fail on background poll -> existing rows stay intact and #nocBanner shows warning
    shouldFail = true;
    const bgOk = await loadNocOrders();
    assert.equal(bgOk, false);
    assert.match(mockDoc.getElementById('nocList').innerHTML, /WM18778/);
    assert.equal(mockDoc.getElementById('nocBanner').classList.contains('show'), true);
    assert.match(mockDoc.getElementById('nocBanner').innerHTML, /No se pudo actualizar SaePlus/);
  });

  it('tracks new NOC orders in topbar notifications, plays sound on new NOC orders only, navigates to detail on click, and clears unread', async () => {
    let batch = MOCK_NOC_ORDERS;
    const navigated = [];
    let soundCalls = 0;
    initNocView({
      onNavigateToNoc: () => navigated.push('noc'),
      playSoundImpl: () => {
        soundCalls += 1;
      },
      fetchOrdersImpl: async () => ({
        data: batch,
        totalCount: batch.length,
        returnedCount: batch.length,
        truncated: false,
        fetchedAt: '2026-12-11T18:00:00.000Z',
        fromCache: false,
      }),
    });

    // Initial baseline load produces 0 unread notifications and 0 sound plays
    await loadNocOrders();
    assert.equal(soundCalls, 0);
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
    assert.match(mockDoc.getElementById('nocNotifList').innerHTML, /Sin órdenes nuevas/);

    // Subsequent poll with 1 new NOC order + 1 new non-NOC order notifies only for the NOC order
    batch = [
      {
        idOrden: 'ORD-NEW-NOC',
        nroOrden: 'WM19001',
        nroContrato: 'WM050001',
        cliente: 'Cliente Nuevo <script>xss</script>',
        statusOrden: 'CREADA',
        tipoOrden: 'ORDEN DE RECLAMOS WAVE',
        detalleTipoOrden: 'SIN NAVEGACION',
        fechaOrden: '11/12/2026',
        fechaCompromiso: '11/12/2026',
        observacion: 'Escalado por soporte nivel 2',
        franquicia: 'WAVE MGTA',
        ciudad: 'PORLAMAR',
        sector: 'CENTRO',
        grupoTrabajo: 'Soporte nivel 2',
        razon: '',
        tiempoAtencion: '24 horas',
        tiempoTranscurrido: '5 min',
        sla: 'ok',
        slaLabel: 'Con tiempo',
        hasRejections: false,
      },
      {
        idOrden: 'ORD-NEW-OTHER',
        nroOrden: 'WM19002',
        nroContrato: 'WM050002',
        cliente: 'Otro Cliente',
        statusOrden: 'CREADA',
        tipoOrden: 'ORDEN DE SERVICIOS',
        detalleTipoOrden: 'OTRO',
        fechaOrden: '11/12/2026',
        fechaCompromiso: '11/12/2026',
        observacion: 'Instalación normal',
        franquicia: 'WAVE MGTA',
        ciudad: 'PORLAMAR',
        sector: 'CENTRO',
        grupoTrabajo: 'OPERACIONES',
        razon: '',
        tiempoAtencion: '24 horas',
        tiempoTranscurrido: '5 min',
        sla: 'ok',
        slaLabel: 'Con tiempo',
        hasRejections: false,
      },
      ...MOCK_NOC_ORDERS,
    ];

    await loadNocOrders();
    assert.equal(soundCalls, 1);
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), false);
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '1');
    const notifHtml = mockDoc.getElementById('nocNotifList').innerHTML;
    assert.match(notifHtml, /WM19001/);
    assert.doesNotMatch(notifHtml, /WM19002/);
    assert.doesNotMatch(notifHtml, /<script>/i);

    // Toggle panel open
    await mockDoc.getElementById('btnNocNotif').click();
    assert.equal(mockDoc.getElementById('nocNotifPanel').classList.contains('show'), true);

    // Click notification item -> navigates to NOC, closes panel, marks read, opens detail modal
    const itemBtn = mockDoc.getElementById('nocNotifList').querySelector('[data-notif-order]');
    await mockDoc.getElementById('nocNotifList').dispatchEvent({ type: 'click', target: itemBtn });
    assert.deepEqual(navigated, ['noc']);
    assert.equal(mockDoc.getElementById('nocNotifPanel').classList.contains('show'), false);
    assert.equal(mockDoc.getElementById('nocDetailModal').classList.contains('show'), true);
    assert.equal(mockDoc.getElementById('nocModalTitle').textContent, 'Orden · WM19001');
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);

    // Trigger another new order and test Marcar leídas
    batch = [
      {
        ...batch[0],
        idOrden: 'ORD-NEW-NOC-2',
        nroOrden: 'WM19003',
      },
      ...batch,
    ];
    await loadNocOrders();
    assert.equal(mockDoc.getElementById('nocNotifBadge').textContent, '1');
    await mockDoc.getElementById('btnNocNotifClear').click();
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
    assert.match(mockDoc.getElementById('nocNotifList').innerHTML, /Sin órdenes nuevas/);

    // Adding only excluded orders (OPERACIONES or Soporte NOC) must NOT trigger sound or unread notification
    const prevSoundCalls = soundCalls;
    batch = [
      {
        ...batch[1],
        idOrden: 'ORD-NON-NOC-ONLY',
        nroOrden: 'WM19099',
        grupoTrabajo: 'OPERACIONES',
        observacion: 'SOPORTE L1 Y L2 (NOC): asignada a operaciones',
      },
      {
        ...batch[1],
        idOrden: 'ORD-SOPORTE-NOC-ONLY',
        nroOrden: 'WM19100',
        grupoTrabajo: '',
        observacion: 'Escalado a Soporte NOC',
      },
      ...batch,
    ];
    await loadNocOrders();
    assert.equal(soundCalls, prevSoundCalls);
    assert.equal(mockDoc.getElementById('nocNotifBadge').classList.contains('is-hidden'), true);
  });

  it('recalculates real elapsed minutes from createdAt to queriedAt and displays horaOrden in list and modal', async () => {
    initNocView({
      fetchOrdersImpl: async () => ({
        data: [
          {
            idOrden: 'ORD-REAL-TIME',
            nroOrden: 'WM20001',
            nroContrato: 'WM090001',
            cliente: 'Abonado Tiempo Real',
            statusOrden: 'CREADA',
            tipoOrden: 'ORDEN DE RECLAMOS WAVE',
            detalleTipoOrden: 'SIN NAVEGACION',
            fechaOrden: '14/12/2026',
            horaOrden: '09:05:25',
            createdAt: '2026-12-14T13:05:25.000Z',
            fechaCompromiso: '14/12/2026',
            observacion: 'SOPORTE L1 Y L2 (NOC): Revisar enlace',
            franquicia: 'WAVE MGTA',
            ciudad: 'PORLAMAR',
            sector: 'CENTRO',
            grupoTrabajo: 'Soporte nivel 1',
            razon: '',
            tiempoAtencion: '24 horas',
            tiempoTranscurrido: '0 min',
            sla: 'ok',
            slaLabel: 'Con tiempo',
            hasRejections: false,
          },
        ],
        totalCount: 1,
        returnedCount: 1,
        truncated: false,
        fetchedAt: '2026-12-14T13:05:30.000Z',
        queriedAt: '2026-12-14T13:47:25.000Z',
        fromCache: true,
      }),
    });

    await loadNocOrders();
    const listHtml = mockDoc.getElementById('nocList').innerHTML;
    assert.match(listHtml, /42 min/);
    assert.match(listHtml, /14\/12\/2026 · 09:05:25/);
    assert.match(listHtml, /Vencida/);

    assert.equal(openNocOrderDetail('ORD-REAL-TIME'), true);
    const modalHtml = mockDoc.getElementById('nocModalMeta').innerHTML;
    assert.match(modalHtml, /14\/12\/2026 · 09:05:25/);
    assert.match(modalHtml, /42 min/);
  });
});

describe('notification sound player', () => {
  it('reuses Audio instance with NOC_NOTIFICATION_SOUND_URL, resets currentTime, and handles autoplay rejections safely', async () => {
    const origAudio = globalThis.Audio;
    const created = [];
    let playCount = 0;
    globalThis.Audio = class MockAudio {
      constructor(src) {
        this.src = src;
        this.preload = '';
        this.currentTime = 2;
        created.push(this);
      }
      play() {
        playCount += 1;
        return Promise.reject(new Error('Autoplay blocked'));
      }
    };

    try {
      resetNotificationAudio();
      await playNotificationSound();
      await playNotificationSound();
      assert.equal(created.length, 1);
      assert.equal(created[0].src, NOC_NOTIFICATION_SOUND_URL);
      assert.equal(created[0].preload, 'auto');
      assert.equal(created[0].currentTime, 0);
      assert.equal(playCount, 2);
    } finally {
      resetNotificationAudio();
      if (origAudio === undefined) {
        delete globalThis.Audio;
      } else {
        globalThis.Audio = origAudio;
      }
    }
  });
});

describe('Push notifications UI and fallback integration', () => {
  beforeEach(resetTestEnv);

  it('handles unsupported browsers and denied Notification permissions cleanly', async () => {
    initPushNotifications({ envOverrides: { Notification: null } });
    assert.equal(getPushState().supported, false);
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'No compatible');
    assert.equal(mockDoc.getElementById('btnPushToggle').disabled, true);

    resetTestEnv();
    class DeniedNotification {
      static permission = 'default';
      static async requestPermission() {
        DeniedNotification.permission = 'denied';
        return 'denied';
      }
    }
    initPushNotifications({ envOverrides: { Notification: DeniedNotification } });
    await mockDoc.getElementById('btnPushToggle').click();
    assert.equal(getPushState().mode, 'denied');
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'Bloqueadas en navegador');
    assert.equal(mockDoc.getElementById('btnPushToggle').disabled, true);
  });

  it('falls back to browser desktop Notification API when VAPID is unconfigured and handles click callbacks', async () => {
    const shown = [];
    const clickedData = [];
    let focused = 0;

    class MockNotification {
      static permission = 'default';
      static async requestPermission() {
        MockNotification.permission = 'granted';
        return 'granted';
      }
      constructor(title, options) {
        this.title = title;
        this.options = options;
        this.onclick = null;
        this.closed = false;
        shown.push(this);
      }
      close() {
        this.closed = true;
      }
    }

    initPushNotifications({
      onNotificationClick: (data) => clickedData.push(data),
      envOverrides: {
        Notification: MockNotification,
        window: { focus: () => { focused += 1; } },
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, configured: false, publicKey: '' }),
        }),
      },
    });

    const state = await enablePushNotifications();
    assert.equal(state.enabled, true);
    assert.equal(state.mode, 'local');
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'Activas (navegador)');
    assert.equal(mockDoc.getElementById('btnPushToggle').textContent, 'Desactivar');

    const eventNotifSent = await notifyEventsPush([
      {
        dbId: 77,
        id: 'EV-I-0000077',
        corr: '0000077',
        estado: 'INICIO',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
      },
      {
        dbId: 78,
        id: 'EV-A-0000077',
        corr: '0000077',
        estado: 'ACTUALIZACION',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
      },
      {
        dbId: 79,
        id: 'EV-F-0000077',
        corr: '0000077',
        estado: 'FINALIZACION',
        tipoFalla: 'Avería de Red',
        olt: 'HUB-CARUPANO',
      },
    ]);
    assert.equal(eventNotifSent, false);
    assert.equal(shown.length, 0);

    await notifyNocOrdersPush([
      {
        idOrden: 'ORD-55',
        nroOrden: 'WM5500',
        cliente: 'Cliente Push',
        grupoTrabajo: 'Soporte nivel 2',
        tipoOrden: 'ORDEN DE RECLAMOS WAVE',
      },
    ]);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].title, 'Nueva orden SAE: WM5500');
    assert.equal(shown[0].options.tag, 'noc-order-ORD-55');

    shown[0].onclick();
    assert.equal(focused, 1);
    assert.equal(shown[0].closed, true);
    assert.deepEqual(clickedData, [{ type: 'noc-order', orderId: 'ORD-55' }]);
  });

  it('registers Service Worker, subscribes to PushManager with VAPID public key, handles SW click messages, and unsubscribes', async () => {
    const shownSw = [];
    const clicked = [];
    const received = [];
    const fetchCalls = [];
    const swListeners = new Map();
    let unsubscribed = false;

    const validPubKeyBytes = new Uint8Array(65);
    validPubKeyBytes[0] = 0x04;
    const validPubKeyB64 = Buffer.from(validPubKeyBytes)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

    const mockSubscription = {
      endpoint: 'https://push.example/sub/browser-1',
      toJSON: () => ({
        endpoint: 'https://push.example/sub/browser-1',
        keys: { p256dh: 'BTestKey', auth: 'AuthSecret' },
      }),
      unsubscribe: async () => {
        unsubscribed = true;
        return true;
      },
    };

    const mockReg = {
      pushManager: {
        getSubscription: async () => null,
        subscribe: async (opts) => {
          assert.equal(opts.userVisibleOnly, true);
          assert.equal(opts.applicationServerKey.length, 65);
          return mockSubscription;
        },
      },
      showNotification: async (title, opts) => {
        shownSw.push({ title, opts });
      },
    };

    class GrantedNotification {
      static permission = 'granted';
    }

    initPushNotifications({
      onNotificationClick: (data) => clicked.push(data),
      onPushReceived: (data) => received.push(data),
      envOverrides: {
        Notification: GrantedNotification,
        navigator: {
          serviceWorker: {
            register: async (swUrl) => {
              assert.equal(swUrl, './sw.js');
              return mockReg;
            },
            addEventListener: (type, fn) => {
              swListeners.set(type, fn);
            },
          },
        },
        fetchImpl: async (url, opts) => {
          fetchCalls.push({ url, opts });
          if (url.startsWith('api/push/public-key')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, configured: true, publicKey: validPubKeyB64 }),
            };
          }
          if (url === 'api/push/subscribe') {
            return {
              ok: true,
              status: 201,
              json: async () => ({ ok: true, subscribed: true }),
            };
          }
          if (url === 'api/push/unsubscribe') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, unsubscribed: true, deleted: true }),
            };
          }
          throw new Error(`Unexpected fetch: ${url}`);
        },
      },
    });

    const state = await enablePushNotifications();
    assert.equal(state.enabled, true);
    assert.equal(state.mode, 'web-push');
    assert.equal(getActivePushEndpoint(), 'https://push.example/sub/browser-1');
    assert.equal(mockDoc.getElementById('pushStatusText').textContent, 'Activas (2° plano)');
    assert.ok(fetchCalls.some((c) => c.url === 'api/push/subscribe'));

    await notifyNocOrdersPush([{ idOrden: 'ORD-88', nroOrden: 'WM8800', cliente: 'SW Client' }]);
    assert.equal(shownSw.length, 1);
    assert.equal(shownSw[0].title, 'Nueva orden SAE: WM8800');

    // Simulate notificationclick and push wake-up postMessage from Service Worker
    swListeners.get('message')?.({ data: { type: 'NOC_PUSH_RECEIVED', data: { type: 'noc-order', orderId: 'ORD-88' } } });
    assert.deepEqual(received, [{ type: 'noc-order', orderId: 'ORD-88' }]);
    swListeners.get('message')?.({ data: { type: 'NOC_PUSH_CLICK', data: { type: 'noc-order', orderId: 'ORD-88' } } });
    assert.deepEqual(clicked, [{ type: 'noc-order', orderId: 'ORD-88' }]);

    // Update mock getSubscription to return active subscription on disable
    mockReg.pushManager.getSubscription = async () => mockSubscription;
    const disabledState = await disablePushNotifications();
    assert.equal(disabledState.enabled, false);
    assert.equal(unsubscribed, true);
    assert.equal(getActivePushEndpoint(), '');
    assert.ok(fetchCalls.some((c) => c.url === 'api/push/unsubscribe'));
  });
});
