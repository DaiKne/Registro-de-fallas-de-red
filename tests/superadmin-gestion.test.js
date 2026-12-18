import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createD1Mock } from './helpers/d1Mock.js';
import worker from '../worker/index.js';
import { ensureOrdenesSaeTables } from '../worker/ordenesSaeRepository.js';
import { AUTH_ROLES } from '../js/config.js';
import { clearSession, createSession } from '../js/services/auth.js';
import { applySyncedRows, setCatalogs, store } from '../js/state/store.js';
import {
  getActiveGestionTab,
  initGestionView,
  renderGestionView,
  setActiveGestionTab,
} from '../js/ui/gestionView.js';
import {
  initOrdenesSaeGestion,
  loadOrdenesSaeGestion,
  resetOrdenesSaeGestionState,
  setOrdenesSaeGestionList,
} from '../js/ui/ordenesSaeGestion.js';
import {
  initReportesGestion,
  openReporteEditModal,
  renderReportesGestion,
  resetReportesGestionState,
} from '../js/ui/reportesGestion.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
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

function createClassList(initial = []) {
  const set = new Set(initial);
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

function parseButtonsFromHtml(html, parent) {
  const nodes = [];
  const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
  let match;
  while ((match = btnRe.exec(html)) !== null) {
    const attrsStr = match[1] || '';
    const btn = createMockEl('button');
    btn.parentNode = parent;
    btn.innerHTML = match[2] || '';
    const classMatch = /class="([^"]*)"/i.exec(attrsStr);
    if (classMatch) btn.className = unescapeAttr(classMatch[1]);
    const attrRe = /data-([a-z0-9-]+)="([^"]*)"/gi;
    let attrMatch;
    while ((attrMatch = attrRe.exec(attrsStr)) !== null) {
      const camel = attrMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      btn.dataset[camel] = unescapeAttr(attrMatch[2]);
    }
    nodes.push(btn);
  }
  return nodes;
}

function createMockEl(tagName = 'div', id = '', initialClasses = []) {
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _hasValue = false;

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    dataset: {},
    style: {},
    disabled: false,
    checked: false,
    children: [],
    options: [],
    parentNode: null,
    classList: createClassList(initialClasses),
    _parsedButtons: [],
    textContent: '',
    set className(val) {
      el.classList = createClassList(String(val || '').split(/\s+/).filter(Boolean));
    },
    get className() {
      return '';
    },
    set innerHTML(val) {
      _innerHTML = String(val ?? '');
      el._parsedButtons = [];
      el.children = [];
      el.options = [];
      el._parsedButtons = parseButtonsFromHtml(_innerHTML, el);
    },
    get innerHTML() {
      return _innerHTML;
    },
    get value() {
      if (tagName === 'select' && !_hasValue && el.options.length > 0) {
        return el.options[0].value;
      }
      return _value;
    },
    set value(v) {
      _value = String(v ?? '');
      _hasValue = true;
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      if (child.tagName === 'OPTION') {
        el.options.push(child);
      }
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(evt = {}) {
      const event = { ...evt, target: evt.target || el, preventDefault() {} };
      for (const fn of listeners.get(event.type) || []) {
        await fn(event);
      }
    },
    async click() {
      await el.dispatchEvent({ type: 'click', target: el });
    },
    focus() {},
    setAttribute() {},
    closest(sel) {
      const check = (node) => {
        if (!node) return false;
        if (sel === '[data-os-gestion-delete]') return node.dataset?.osGestionDelete !== undefined;
        if (sel === '[data-rep-status]') return node.dataset?.repStatus !== undefined;
        if (sel === '[data-rep-gestion-edit]') return node.dataset?.repGestionEdit !== undefined;
        if (sel === '[data-rep-gestion-delete]') return node.dataset?.repGestionDelete !== undefined;
        if (sel === '[data-g-tab]') return node.dataset?.gTab !== undefined;
        return false;
      };
      return check(el) ? el : null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-os-gestion-delete]') {
        return el._parsedButtons.filter((b) => b.dataset.osGestionDelete !== undefined);
      }
      if (sel === '[data-rep-status]') {
        return el._parsedButtons.filter((b) => b.dataset.repStatus !== undefined);
      }
      if (sel === '[data-rep-gestion-edit]') {
        return el._parsedButtons.filter((b) => b.dataset.repGestionEdit !== undefined);
      }
      if (sel === '[data-rep-gestion-delete]') {
        return el._parsedButtons.filter((b) => b.dataset.repGestionDelete !== undefined);
      }
      return [];
    },
  };
  return el;
}

function createGestionDom() {
  const els = new Map([
    ['gTabs', createMockEl('div', 'gTabs')],
    ['gSectionTitle', createMockEl('h2', 'gSectionTitle')],
    ['gSectionSubtitle', createMockEl('p', 'gSectionSubtitle')],
    ['gSearch', createMockEl('input', 'gSearch')],
    ['btnGestionAdd', createMockEl('button', 'btnGestionAdd')],
    ['gList', createMockEl('div', 'gList')],
    ['reporteEditModal', createMockEl('div', 'reporteEditModal')],
    ['repEditTitle', createMockEl('h3', 'repEditTitle')],
    ['repEditSubtitle', createMockEl('div', 'repEditSubtitle')],
    ['repEditEstado', createMockEl('select', 'repEditEstado')],
    ['repEditAnalista', createMockEl('select', 'repEditAnalista')],
    ['repEditTipoFalla', createMockEl('select', 'repEditTipoFalla')],
    ['repEditOlt', createMockEl('input', 'repEditOlt')],
    ['repEditOltList', createMockEl('datalist', 'repEditOltList')],
    ['repEditTarjeta', createMockEl('input', 'repEditTarjeta')],
    ['repEditPon', createMockEl('input', 'repEditPon')],
    ['repEditCajaNap', createMockEl('input', 'repEditCajaNap')],
    ['repEditCoordenadas', createMockEl('input', 'repEditCoordenadas')],
    ['repEditTicket', createMockEl('input', 'repEditTicket')],
    ['repEditUsuarios', createMockEl('input', 'repEditUsuarios')],
    ['repEditTiempo', createMockEl('input', 'repEditTiempo')],
    ['repEditObservacion', createMockEl('textarea', 'repEditObservacion')],
    ['btnGuardarReporteEdit', createMockEl('button', 'btnGuardarReporteEdit')],
    ['btnCancelarReporteEdit', createMockEl('button', 'btnCancelarReporteEdit')],
    ['btnCloseRepEditModal', createMockEl('button', 'btnCloseRepEditModal')],
    ['toast', createMockEl('div', 'toast')],
  ]);

  const tabConfigs = [
    ['analistas', false],
    ['equipos', false],
    ['tipos-falla', false],
    ['usuarios', false],
    ['remitidos', true],
    ['ordenes-sae', true],
    ['reportes', true],
  ];
  const gTabs = els.get('gTabs');
  const superadminNodes = [];
  for (const [key, superOnly] of tabConfigs) {
    const btn = createMockEl('button', '', key === 'analistas' ? ['active'] : []);
    btn.dataset.gTab = key;
    btn.dataset.gcount = key;
    if (superOnly) {
      btn.dataset.superadminOnly = 'true';
      btn.classList.add('is-hidden');
      superadminNodes.push(btn);
    }
    gTabs.appendChild(btn);
  }

  return {
    getElementById: (id) => els.get(id) ?? null,
    createElement: (tag) => createMockEl(tag),
    querySelectorAll: (sel) => {
      if (sel === '#gTabs [data-gcount]' || sel === '#gTabs [data-g-tab]') {
        return gTabs.children;
      }
      if (sel === '[data-superadmin-only]') {
        return superadminNodes;
      }
      return [];
    },
    querySelector: (sel) => {
      if (sel === '#gTabs [data-g-tab].active') {
        return gTabs.children.find((b) => b.classList.contains('active')) || null;
      }
      return null;
    },
    addEventListener() {},
  };
}

const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
const origSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
const origConfirm = Object.getOwnPropertyDescriptor(globalThis, 'confirm');
const origFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');

let mockDoc = createGestionDom();
Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: createMemoryStorage() });

after(() => {
  clearSession();
  if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
  else delete globalThis.document;
  if (origSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', origSessionStorage);
  else delete globalThis.sessionStorage;
  if (origConfirm) Object.defineProperty(globalThis, 'confirm', origConfirm);
  else delete globalThis.confirm;
  if (origFetch) Object.defineProperty(globalThis, 'fetch', origFetch);
  else delete globalThis.fetch;
});

async function loginToken(env, clave) {
  const res = await worker.fetch(
    new Request('https://registro-noc.workers.dev/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clave, scope: 'noc' }),
    }),
    env
  );
  const body = await res.json();
  return body.token;
}

describe('Worker superadmin endpoints: DELETE /ordenes-sae/:id and PUT/DELETE /registros/:corr', () => {
  it('enforces superadmin-only access on DELETE /api/ordenes-sae/:id and detaches tracking row', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = { DB: db, CORS_ALLOWED_ORIGINS: '*', AUTH_TOKEN_SECRET: 'test-secret' };

    try {
      await ensureOrdenesSaeTables(db);
      const ins = await db
        .prepare('INSERT INTO ordenes_sae (descripcion, analista_id, fecha_registro) VALUES (?, ?, ?)')
        .bind(
          JSON.stringify({ idOrden: 'ORD-55', nroOrden: 'WM55001', statusOrden: 'FINALIZADA' }),
          3,
          '2026-12-18 10:00:00'
        )
        .run();
      const orderId = Number(ins.meta.last_row_id);

      await db
        .prepare(
          'INSERT INTO ordenes_sae_seguimiento (id_orden, nro_orden, first_seen_at, watch_until, status, ordenes_sae_id) ' +
            "VALUES (?, ?, '2026-12-18T13:00:00Z', '2026-12-19T13:00:00Z', 'FINALIZADA', ?)"
        )
        .bind('ORD-55', 'WM55001', orderId)
        .run();

      const adminToken = await loginToken(env, 'wave2026');
      const analistaToken = await loginToken(env, 'wave123');
      const superToken = await loginToken(env, '31241');

      const unauth = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/ordenes-sae/${orderId}`, { method: 'DELETE' }),
        env
      );
      assert.equal(unauth.status, 401);

      for (const token of [adminToken, analistaToken]) {
        const deny = await worker.fetch(
          new Request(`https://registro-noc.workers.dev/api/ordenes-sae/${orderId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }),
          env
        );
        assert.equal(deny.status, 403);
      }

      const delRes = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/ordenes-sae/${orderId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${superToken}` },
        }),
        env
      );
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.deleted, true);

      const remaining = await db.prepare('SELECT id FROM ordenes_sae WHERE id = ?').bind(orderId).first();
      assert.equal(remaining, null);

      const segRow = await db
        .prepare('SELECT status, ordenes_sae_id FROM ordenes_sae_seguimiento WHERE id_orden = ?')
        .bind('ORD-55')
        .first();
      assert.equal(segRow.status, 'FINALIZADA');
      assert.equal(segRow.ordenes_sae_id, null);

      const missing = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/ordenes-sae/${orderId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${superToken}` },
        }),
        env
      );
      assert.equal(missing.status, 404);
    } finally {
      close();
    }
  });

  it('enforces superadmin-only access on PUT and DELETE /api/registros/:corr across all event rows and derivations', async () => {
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = { DB: db, CORS_ALLOWED_ORIGINS: '*', AUTH_TOKEN_SECRET: 'test-secret' };

    try {
      const adminToken = await loginToken(env, 'wave2026');
      const analistaToken = await loginToken(env, 'wave123');
      const superToken = await loginToken(env, '31241');

      // Create INICIO + ACTUALIZACION for event 0000001
      const c1 = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/registros', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${analistaToken}` },
          body: JSON.stringify({
            estado: 'INICIO',
            analista: 'David Moro',
            fecha: '2026-12-18',
            hora: '08:00',
            tipoFalla: 'Afectación OLT',
            olt: 'OLT-CENTRO-01',
            tarjeta: '1',
            pon: '2',
            usuarios: 12,
            observacion: 'Obs inicial original',
          }),
        }),
        env
      );
      assert.equal(c1.status, 201);
      const { corr } = await c1.json();

      const c2 = await worker.fetch(
        new Request('https://registro-noc.workers.dev/api/registros', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${analistaToken}` },
          body: JSON.stringify({
            id: `EV-A-${corr}`,
            estado: 'ACTUALIZACION',
            analista: 'David Moro',
            fecha: '2026-12-18',
            hora: '08:00',
            horaAccion: '08:30',
            tipoFalla: 'Afectación OLT',
            olt: 'OLT-CENTRO-01',
            observacionActualizacion: 'En revisión',
          }),
        }),
        env
      );
      assert.equal(c2.status, 201);

      // Non-superadmin denied on PUT and DELETE
      const unauthPut = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ observacion: 'X' }),
        }),
        env
      );
      assert.equal(unauthPut.status, 401);

      for (const token of [adminToken, analistaToken]) {
        const denyPut = await worker.fetch(
          new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ observacion: 'X' }),
          }),
          env
        );
        assert.equal(denyPut.status, 403);

        const denyDel = await worker.fetch(
          new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }),
          env
        );
        assert.equal(denyDel.status, 403);
      }

      // Superadmin edits event fields + updates latest row estado to FINALIZACION
      const editRes = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superToken}` },
          body: JSON.stringify({
            estado: 'FINALIZACION',
            tipoFalla: 'Avería de Red',
            olt: 'OLT-NORTE-99',
            ticket: 'TCK-999',
            usuarios: 45,
            observacion: 'Obs inicial editada',
          }),
        }),
        env
      );
      assert.equal(editRes.status, 200);
      const editBody = await editRes.json();
      assert.equal(editBody.data.length, 2);
      assert.equal(editBody.data[0].olt, 'OLT-NORTE-99');
      assert.equal(editBody.data[1].estado, 'FINALIZACION');
      assert.equal(editBody.data[1].id, `EV-F-${corr}`);
      assert.equal(editBody.data[1].ticket, 'TCK-999');
      assert.equal(editBody.data[1].usuarios, 45);
      assert.equal(editBody.data[0].observacion, 'Obs inicial editada');

      // Superadmin deletes the event (all rows)
      const delRes = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${superToken}` },
        }),
        env
      );
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.deleted, true);
      assert.equal(delBody.deletedRows, 2);

      const getAfter = await worker.fetch(
        new Request(`https://registro-noc.workers.dev/api/registros/${corr}`, {
          headers: { Authorization: `Bearer ${superToken}` },
        }),
        env
      );
      assert.equal(getAfter.status, 404);
    } finally {
      close();
    }
  });
});

describe('Frontend Gestión: Historial SAE & Reportes (superadmin-only)', () => {
  beforeEach(() => {
    mockDoc = createGestionDom();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
    globalThis.sessionStorage.removeItem('nocMovil_authSession');
    clearSession();
    store.apiBaseUrl = 'api';
    setCatalogs({
      analistas: [{ id: 3, nombre: 'David Moro' }],
      tiposFalla: [
        { id: 1, descripcion: 'Caída de PON' },
        { id: 2, descripcion: 'Falla de Fibra' },
      ],
      equipos: [{ id: 1, descripcion: 'OLT-CENTRO-01' }],
    });
    applySyncedRows([]);
    resetOrdenesSaeGestionState();
    resetReportesGestionState();
  });

  it('guards ordenes-sae and reportes tabs for non-superadmin and deletes/edits for superadmin', async () => {
    let activeRole = AUTH_ROLES.ADMIN;
    let saeChangedCalls = 0;
    let reportesChangedCalls = 0;
    const fetchCalls = [];

    globalThis.confirm = () => true;
    globalThis.fetch = async (url, opts = {}) => {
      fetchCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
      if (String(url).includes('/ordenes-sae/') && opts.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, id: 10, deleted: true }), { status: 200 });
      }
      if (String(url).includes('/ordenes-sae')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: [
              {
                id: 10,
                nroOrden: 'WM20010',
                nroContrato: 'WM001100',
                cliente: 'Cliente Demo',
                tipoOrden: 'ORDEN DE RECLAMOS WAVE',
                analistaNombre: 'David Moro',
                tiempoTranscurridoSeg: 515,
                tiempoTranscurridoMin: 8,
                tiempoTranscurridoTexto: '8 min 35 seg',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (String(url).includes('/registros/0000001') && opts.method === 'PUT') {
        return new Response(JSON.stringify({ ok: true, corr: '0000001', data: [] }), { status: 200 });
      }
      if (String(url).includes('/registros/0000001') && opts.method === 'DELETE') {
        return new Response(JSON.stringify({ ok: true, corr: '0000001', deleted: true, deletedRows: 1 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    initGestionView({ getRole: () => activeRole });
    initOrdenesSaeGestion({
      getRole: () => activeRole,
      onOrdenesChanged: () => {
        saeChangedCalls += 1;
      },
    });
    initReportesGestion({
      getRole: () => activeRole,
      onReportesChanged: () => {
        reportesChangedCalls += 1;
      },
    });

    // Admin cannot switch to ordenes-sae or reportes
    setActiveGestionTab('ordenes-sae');
    assert.equal(getActiveGestionTab(), 'analistas');
    setActiveGestionTab('reportes');
    assert.equal(getActiveGestionTab(), 'analistas');

    // Switch to superadmin
    activeRole = AUTH_ROLES.SUPERADMIN;
    createSession({
      token: 'tok-super',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      user: { id: 1, nombre: 'Superadmin', rol: 'superadmin' },
    });

    // 1) Historial SAE tab
    await loadOrdenesSaeGestion(AUTH_ROLES.SUPERADMIN);
    setActiveGestionTab('ordenes-sae');
    assert.equal(getActiveGestionTab(), 'ordenes-sae');
    renderGestionView();

    const gList = mockDoc.getElementById('gList');
    assert.match(gList.innerHTML, /WM20010/);
    assert.match(gList.innerHTML, /8 min 35 seg/);
    assert.equal(mockDoc.getElementById('btnGestionAdd').classList.contains('is-hidden'), true);

    const delSaeBtn = gList.querySelectorAll('[data-os-gestion-delete]')[0];
    assert.ok(delSaeBtn);
    await gList.dispatchEvent({ type: 'click', target: delSaeBtn });
    assert.equal(saeChangedCalls, 1);
    assert.doesNotMatch(gList.innerHTML, /WM20010/);

    // 2) Reportes tab
    applySyncedRows([
      {
        dbId: 1,
        id: 'EV-I-0000001',
        estado: 'INICIO',
        analista: 'David Moro',
        fecha: '2026-12-18',
        hora: '09:00',
        tipoFalla: 'Caída de PON',
        olt: 'OLT-CENTRO-01',
        usuarios: 15,
        observacion: 'Corte en sector centro',
        timestamp: '2026-12-18T09:00:00-04:00',
      },
    ]);
    setActiveGestionTab('reportes');
    renderGestionView();
    assert.match(gList.innerHTML, /EV-I-0000001/);
    assert.match(gList.innerHTML, /Corte en sector centro/);

    // Edit modal
    assert.equal(openReporteEditModal('0000001', AUTH_ROLES.SUPERADMIN), true);
    assert.equal(mockDoc.getElementById('reporteEditModal').classList.contains('show'), true);
    mockDoc.getElementById('repEditTipoFalla').value = 'Falla de Fibra';
    mockDoc.getElementById('repEditObservacion').value = 'Observación corregida';
    await mockDoc.getElementById('btnGuardarReporteEdit').click();
    assert.equal(mockDoc.getElementById('reporteEditModal').classList.contains('show'), false);
    assert.equal(reportesChangedCalls, 1);
    const putCall = fetchCalls.find((c) => c.method === 'PUT' && c.url.includes('/registros/0000001'));
    assert.ok(putCall);
    assert.equal(JSON.parse(putCall.body).observacion, 'Observación corregida');

    // Delete report
    const delRepBtn = gList.querySelectorAll('[data-rep-gestion-delete]')[0];
    assert.ok(delRepBtn);
    await gList.dispatchEvent({ type: 'click', target: delRepBtn });
    assert.equal(reportesChangedCalls, 2);
    assert.ok(fetchCalls.some((c) => c.method === 'DELETE' && c.url.includes('/registros/0000001')));

    // Confirm index.html has superadmin tabs & edit modal
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-g-tab="ordenes-sae"[^>]*data-superadmin-only="true"/);
    assert.match(html, /data-g-tab="reportes"[^>]*data-superadmin-only="true"/);
    assert.match(html, /id="reporteEditModal"/);
  });
});
