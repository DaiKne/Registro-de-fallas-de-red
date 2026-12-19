import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildOrdenesSaeCsv,
  buildOrdenesSaeExportFilename,
  buildOrdenesSaeJson,
  buildOrdenesSaeXlsx,
} from '../js/domain/export.js';
import {
  filterOrdenesSaeList,
  formatOrdenSaeSummary,
  initOrdenesSaeView,
  loadOrdenesSae,
  openOrdenSaeDetail,
  resetOrdenesSaeViewState,
} from '../js/ui/ordenesSaeView.js';
import { store } from '../js/state/store.js';

function createClassList() {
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
  };
}

function createMockElement(tagName = 'div', id = '') {
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    disabled: false,
    parentNode: null,
    children: [],
    dataset: {},
    classList: createClassList(),
    get options() {
      return el.children.filter((c) => c.tagName === 'OPTION');
    },
    get value() {
      if (el.tagName === 'SELECT') {
        const selected = el.options.find((o) => o.selected);
        return selected ? selected.value : _value || el.options[0]?.value || '';
      }
      return _value;
    },
    set value(v) {
      _value = String(v ?? '');
      if (el.tagName === 'SELECT') {
        el.options.forEach((opt) => {
          opt.selected = opt.value === _value;
        });
      }
    },
    get textContent() {
      return _textContent;
    },
    set textContent(v) {
      _textContent = String(v ?? '');
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(html) {
      _innerHTML = String(html ?? '');
      if (_innerHTML === '') {
        el.children = [];
      }
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(eventObj) {
      const evt = typeof eventObj === 'string' ? { type: eventObj } : eventObj;
      evt.target = evt.target || el;
      for (const fn of listeners.get(evt.type) || []) {
        await fn(evt);
      }
    },
    click() {
      return el.dispatchEvent({ type: 'click', target: el });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (sel === '[data-action]' && cur.dataset?.action !== undefined) return cur;
        if (sel === '[data-os-id]' && cur.dataset?.osId !== undefined) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  return el;
}

function createMockDoc() {
  const elements = new Map();
  const ids = [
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
    ['toast', 'div'],
  ];
  for (const [id, tag] of ids) {
    elements.set(id, createMockElement(tag, id));
  }
  return {
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(tag),
  };
}

const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
let mockDoc = createMockDoc();
Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });

after(() => {
  if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
  else delete globalThis.document;
});

const SAMPLE_STORED_ORDERS = [
  {
    id: 10,
    idOrden: 'ORD-10',
    nroOrden: 'WM20010',
    nroContrato: 'WM001100',
    cliente: 'Cliente <script>alert(1)</script>',
    tipoOrden: 'ORDEN DE RECLAMOS WAVE',
    detalleTipoOrden: 'LOS ROJO',
    grupoTrabajo: 'Soporte nivel 1',
    franquicia: 'WAVE MGTA',
    ciudad: 'PORLAMAR',
    sector: 'CENTRO',
    observacion: 'SOPORTE L1 Y L2 (NOC): Revisar potencia',
    comentarioFinalizacion: 'Se normalizó nivel óptico',
    loginEmision: 'WVMIGUEL',
    loginFinalizacion: 'WVDAVID',
    analistaId: 3,
    analistaNombre: 'David Moro',
    fechaInicio: '2026-12-14',
    horaInicio: '10:00:00',
    fechaFinalizacion: '2026-12-14',
    horaFinalizacion: '10:11:35',
    tiempoTranscurridoSeg: 695,
    tiempoTranscurridoMin: 11,
    tiempoTranscurridoTexto: '11 min',
    fechaRegistro: '2026-12-14 10:12:00',
  },
  {
    id: 11,
    idOrden: 'ORD-11',
    nroOrden: 'WM20011',
    nroContrato: 'WM002200',
    cliente: 'Cliente Dos',
    tipoOrden: 'ORDEN DE SERVICIOS',
    detalleTipoOrden: 'SOPORTE L2',
    grupoTrabajo: 'Revisiones NOC',
    franquicia: 'WAVE CPNO',
    ciudad: 'CARUPANO',
    sector: 'PLAYA GRANDE',
    observacion: 'Revisar ONT en puerto',
    comentarioFinalizacion: '',
    loginEmision: 'WVMIGUEL',
    loginFinalizacion: 'WVLUCIA',
    analistaId: 7,
    analistaNombre: 'Lucia Silva',
    fechaInicio: '2026-11-28',
    horaInicio: '08:00:00',
    fechaFinalizacion: '2026-11-28',
    horaFinalizacion: '08:22:15',
    tiempoTranscurridoSeg: 1335,
    tiempoTranscurridoMin: 22,
    tiempoTranscurridoTexto: '22 min',
    fechaRegistro: '2026-11-28 08:23:00',
  },
];

describe('ordenesSae export domain helpers', () => {
  it('builds CSV, JSON, filenames, and valid multi-sheet XLSX workbook for ordenes_sae', () => {
    const csv = buildOrdenesSaeCsv(SAMPLE_STORED_ORDERS);
    assert.ok(csv.startsWith('\uFEFFN° Orden;N° Abonado;'));
    assert.match(csv, /WM20010;WM001100;/);
    assert.match(csv, /David Moro;WVDAVID;2026-12-14;10:00:00;2026-12-14;10:11:35;11;11 min 35 seg/);
    assert.match(csv, /Lucia Silva;WVLUCIA;2026-11-28;08:00:00;2026-11-28;08:22:15;22;22 min 15 seg/);

    const json = JSON.parse(buildOrdenesSaeJson(SAMPLE_STORED_ORDERS, { month: '2026-12' }));
    assert.equal(json.count, 2);
    assert.equal(json.month, '2026-12');
    assert.equal(json.ordenesSae[0].nroOrden, 'WM20010');

    assert.equal(
      buildOrdenesSaeExportFilename('xlsx', { month: '2026-12' }),
      'ordenes_sae_noc_2026-12.xlsx'
    );

    const xlsxBytes = buildOrdenesSaeXlsx(SAMPLE_STORED_ORDERS, { month: '2026-12' });
    assert.ok(xlsxBytes instanceof Uint8Array);
    assert.ok(xlsxBytes.length > 500);
    // PK zip signature
    assert.equal(xlsxBytes[0], 0x50);
    assert.equal(xlsxBytes[1], 0x4b);
  });
});

describe('ordenesSaeView UI integration and role guard', () => {
  beforeEach(() => {
    mockDoc = createMockDoc();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
    store.apiBaseUrl = 'api';
    resetOrdenesSaeViewState();
  });

  it('blocks non-admin role from loading ordenes_sae and renders KPIs, filters, and escaped detail modal for admin', async () => {
    let fetchCalls = 0;
    initOrdenesSaeView({
      getRole: () => 'analista',
      fetchOrdenesSaeImpl: async () => {
        fetchCalls += 1;
        return { data: SAMPLE_STORED_ORDERS, stats: { total: 2, activeTracking: 1 } };
      },
    });

    const analistaOk = await loadOrdenesSae();
    assert.equal(analistaOk, false);
    assert.equal(fetchCalls, 0);
    assert.match(mockDoc.getElementById('osList').innerHTML, /Acceso restringido/);

    // Switch to admin
    initOrdenesSaeView({
      getRole: () => 'admin',
      fetchOrdenesSaeImpl: async (_apiBase, opts) => {
        fetchCalls += 1;
        assert.equal(opts.role, 'admin');
        return {
          data: SAMPLE_STORED_ORDERS,
          stats: { total: 2, activeTracking: 3, avgMinutes: 16.5, withinSla: 1, outsideSla: 1 },
        };
      },
    });

    const adminOk = await loadOrdenesSae();
    assert.equal(adminOk, true);
    assert.equal(fetchCalls, 1);

    const html = mockDoc.getElementById('osList').innerHTML;
    assert.match(html, /WM20010/);
    assert.match(html, /WM20011/);
    assert.match(html, /David Moro/);
    assert.match(html, /11 min 35 seg/);
    assert.match(html, /22 min 15 seg/);
    assert.doesNotMatch(html, /<script>/i);
    assert.match(mockDoc.getElementById('osKpiGrid').innerHTML, /16 min 55 seg/);
    assert.match(mockDoc.getElementById('osSyncInfo').textContent, /3 órdenes en seguimiento \(24 h\)/);

    // Manual refresh triggers sync=true
    const prevFetchCalls = fetchCalls;
    await loadOrdenesSae({ manual: true });
    assert.equal(fetchCalls, prevFetchCalls + 1);

    // Filter by month 2026-12
    assert.equal(filterOrdenesSaeList(SAMPLE_STORED_ORDERS, { month: '2026-12' }).length, 1);
    mockDoc.getElementById('osMonth').value = '2026-12';
    await mockDoc.getElementById('osMonth').dispatchEvent('change');
    assert.match(mockDoc.getElementById('osList').innerHTML, /WM20010/);
    assert.doesNotMatch(mockDoc.getElementById('osList').innerHTML, /WM20011/);

    // Open detail modal -> escapes XSS, shows cierre comment, stays open on backdrop click, closes on close button
    assert.equal(openOrdenSaeDetail(10), true);
    const osModalEl = mockDoc.getElementById('osDetailModal');
    assert.equal(osModalEl.classList.contains('show'), true);
    assert.doesNotMatch(mockDoc.getElementById('osModalMeta').innerHTML, /<script>/i);
    assert.match(mockDoc.getElementById('osModalSubtitle').textContent, /11 min 35 seg/);
    assert.match(mockDoc.getElementById('osModalMeta').innerHTML, /11 min 35 seg/);
    assert.match(formatOrdenSaeSummary(SAMPLE_STORED_ORDERS[0]), /Tiempo transcurrido: 11 min 35 seg/);
    assert.equal(mockDoc.getElementById('osModalComment').textContent, 'Se normalizó nivel óptico');
    await osModalEl.dispatchEvent({ type: 'click', target: osModalEl });
    assert.equal(osModalEl.classList.contains('show'), true);
    await mockDoc.getElementById('btnCloseOsModal').click();
    assert.equal(osModalEl.classList.contains('show'), false);
  });

  it('marks orders over 15 min 0 seg (e.g. 930s = 15 min 30 seg) with danger SLA badge', async () => {
    initOrdenesSaeView({
      getRole: () => 'admin',
      fetchOrdenesSaeImpl: async () => ({
        data: [
          {
            ...SAMPLE_STORED_ORDERS[0],
            id: 99,
            nroOrden: 'WM20099',
            tiempoTranscurridoSeg: 930,
            tiempoTranscurridoMin: 15,
            tiempoTranscurridoTexto: '15 min',
          },
        ],
        stats: { total: 1, activeTracking: 0 },
      }),
    });

    await loadOrdenesSae();
    const html = mockDoc.getElementById('osList').innerHTML;
    assert.match(html, /15 min 30 seg/);
    assert.match(html, /status-pill danger/);
    assert.match(mockDoc.getElementById('osKpiGrid').innerHTML, /15 min 30 seg/);
  });

  it('verifies index.html contains Admin-only Historial SAE nav, page, detail modal, export card, and ?v=76', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-go="ordenesSae"/);
    assert.match(html, /id="pOrdenesSae"/);
    assert.match(html, /id="osDetailModal"/);
    assert.match(html, /id="btnExportOrdenesSaeExcel"/);
    assert.match(html, /\?v=76/);
  });
});
