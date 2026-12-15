import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_ROLES } from '../js/config.js';
import { createSession, clearSession } from '../js/services/auth.js';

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
    get selectedOptions() {
      const match = el.options.find((opt) => opt.value === el.value);
      return match ? [match] : [];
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
        if (sel === '[data-rem-vis]') return node.dataset?.remVis !== undefined;
        if (sel === '[data-rem-gestion-edit]') return node.dataset?.remGestionEdit !== undefined;
        if (sel === '[data-rem-gestion-toggle-hidden]') {
          return node.dataset?.remGestionToggleHidden !== undefined;
        }
        if (sel === '[data-rem-gestion-delete]') return node.dataset?.remGestionDelete !== undefined;
        if (sel === '[data-g-tab]') return node.dataset?.gTab !== undefined;
        return false;
      };
      return check(el) ? el : null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-rem-vis]') return el._parsedButtons.filter((b) => b.dataset.remVis !== undefined);
      if (sel === '[data-rem-gestion-edit]') {
        return el._parsedButtons.filter((b) => b.dataset.remGestionEdit !== undefined);
      }
      if (sel === '[data-rem-gestion-toggle-hidden]') {
        return el._parsedButtons.filter((b) => b.dataset.remGestionToggleHidden !== undefined);
      }
      if (sel === '[data-rem-gestion-delete]') {
        return el._parsedButtons.filter((b) => b.dataset.remGestionDelete !== undefined);
      }
      if (sel === '[data-gcount]') {
        return el.children.filter((c) => c.dataset?.gcount !== undefined);
      }
      if (sel === '[data-g-tab]') {
        return el.children.filter((c) => c.dataset?.gTab !== undefined);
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
    ['remitidoEditModal', createMockEl('div', 'remitidoEditModal')],
    ['remEditTitle', createMockEl('h3', 'remEditTitle')],
    ['remEditSubtitle', createMockEl('div', 'remEditSubtitle')],
    ['reTecnico', createMockEl('select', 'reTecnico')],
    ['reEstado', createMockEl('select', 'reEstado')],
    ['reArea', createMockEl('input', 'reArea')],
    ['reRemitidoPor', createMockEl('input', 'reRemitidoPor')],
    ['reObsDerivacion', createMockEl('textarea', 'reObsDerivacion')],
    ['reObsArea', createMockEl('textarea', 'reObsArea')],
    ['reOculto', createMockEl('input', 'reOculto')],
    ['btnGuardarRemitidoEdit', createMockEl('button', 'btnGuardarRemitidoEdit')],
    ['btnCancelarRemitidoEdit', createMockEl('button', 'btnCancelarRemitidoEdit')],
    ['btnCloseRemEditModal', createMockEl('button', 'btnCloseRemEditModal')],
    ['toast', createMockEl('div', 'toast')],
    ['pOrdenesSae', createMockEl('section', 'pOrdenesSae')],
    ['pExport', createMockEl('section', 'pExport')],
    ['pGestion', createMockEl('section', 'pGestion')],
    ['btnQuickExport', createMockEl('button', 'btnQuickExport')],
  ]);

  const tabConfigs = [
    ['analistas', false],
    ['equipos', false],
    ['tipos-falla', false],
    ['usuarios', false],
    ['remitidos', true],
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
      if (sel === '#gTabs [data-gcount]') {
        return gTabs.children;
      }
      if (sel === '#gTabs [data-g-tab]') {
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

const origDoc = globalThis.document;
const origSessionStorage = globalThis.sessionStorage;
const origConfirm = globalThis.confirm;
const origFetch = globalThis.fetch;

let mockDoc = createGestionDom();
globalThis.document = mockDoc;
globalThis.sessionStorage = createMemoryStorage();

const { store } = await import('../js/state/store.js');
const { applyRolePermissions } = await import('../js/ui/authView.js');
const {
  getActiveGestionTab,
  initGestionView,
  renderGestionView,
  setActiveGestionTab,
} = await import('../js/ui/gestionView.js');
const {
  initRemitidosGestion,
  loadRemitidosGestion,
  resetRemitidosGestionState,
} = await import('../js/ui/remitidosGestion.js');

describe('Superadmin Remitidos management inside Gestión', () => {
  beforeEach(() => {
    mockDoc = createGestionDom();
    globalThis.document = mockDoc;
    globalThis.sessionStorage = createMemoryStorage();
    clearSession();
    resetRemitidosGestionState();
    store.apiBaseUrl = 'https://api.example/api';
  });

  after(() => {
    globalThis.document = origDoc;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.confirm = origConfirm;
    globalThis.fetch = origFetch;
  });

  it('gating: [data-superadmin-only] tab & API routes reject non-superadmin and allow superadmin edit, hide/show, and delete', async () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-g-tab="remitidos" data-superadmin-only="true"/);
    assert.match(html, /id="remitidoEditModal"/);
    assert.match(html, /id="reTecnico"/);
    assert.match(html, /id="reEstado"/);
    assert.match(html, /id="reOculto"/);
    assert.match(html, /id="btnGuardarRemitidoEdit"/);

    // Role gating in authView + gestionView
    applyRolePermissions(AUTH_ROLES.ADMIN, mockDoc);
    const remTabBtn = mockDoc.querySelectorAll('[data-superadmin-only]')[0];
    assert.equal(remTabBtn.classList.contains('is-hidden'), true);

    let currentRole = AUTH_ROLES.ADMIN;
    initGestionView({ getRole: () => currentRole });
    initRemitidosGestion({ getRole: () => currentRole });
    setActiveGestionTab('remitidos');
    assert.equal(getActiveGestionTab(), 'analistas');

    // Switch to superadmin session
    currentRole = AUTH_ROLES.SUPERADMIN;
    createSession({
      token: 'tok-super-1',
      user: { id: 1, nombre: 'Superadmin', rol: AUTH_ROLES.SUPERADMIN },
    });
    applyRolePermissions(AUTH_ROLES.SUPERADMIN, mockDoc);
    assert.equal(remTabBtn.classList.contains('is-hidden'), false);

    let records = [
      {
        id: 11,
        idEvento: 'EV-F-0000011',
        correlativo: '0000011',
        tipoFalla: 'Corte FO <script>alert(1)</script>',
        olt: 'HUB-CARUPANO',
        tecnicoUsuarioId: 7,
        tecnicoNombre: 'Carlos Fibra',
        areaDerivada: 'Planta Externa',
        remitidoPor: 'Analista NOC',
        fechaDerivacion: '2026-12-15 10:00:00',
        estado: 'PENDIENTE',
        observacionDerivacion: 'Revisar caja NAP-11',
        observacionArea: '',
        oculto: false,
      },
      {
        id: 12,
        idEvento: 'EV-F-0000012',
        correlativo: '0000012',
        tipoFalla: 'Atenuación',
        olt: 'HUB-BLUESKY',
        tecnicoUsuarioId: 8,
        tecnicoNombre: 'Luis Empalme',
        areaDerivada: 'Empalme',
        remitidoPor: 'David Moro',
        fechaDerivacion: '2026-12-15 11:00:00',
        estado: 'RESUELTO',
        observacionDerivacion: 'Potencia baja',
        observacionArea: 'Normalizado',
        oculto: true,
      },
    ];

    const calls = [];
    let changedCount = 0;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = opts.method || 'GET';
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url: u, method, body });

      if (u.includes('/derivaciones/destinos')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: [
              { id: 7, nombre: 'Carlos Fibra', area: 'Planta Externa' },
              { id: 8, nombre: 'Luis Empalme', area: 'Empalme' },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.includes('/derivaciones/11') && method === 'PUT') {
        records = records.map((r) =>
          r.id === 11
            ? {
                ...r,
                ...body,
                tecnicoNombre: body.tecnicoUsuarioId === 8 ? 'Luis Empalme' : r.tecnicoNombre,
              }
            : r
        );
        return new Response(JSON.stringify({ ok: true, data: records.find((r) => r.id === 11) }), {
          status: 200,
        });
      }
      if (u.includes('/derivaciones/12') && method === 'DELETE') {
        records = records.filter((r) => r.id !== 12);
        return new Response(JSON.stringify({ ok: true, id: 12, deleted: true }), { status: 200 });
      }
      if (u.includes('/derivaciones')) {
        assert.match(u, /include_hidden=1/);
        return new Response(
          JSON.stringify({
            ok: true,
            data: records,
            stats: { total: records.length, ocultos: records.filter((r) => r.oculto).length },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${method} ${u}`);
    };
    globalThis.confirm = () => true;

    initRemitidosGestion({
      getRole: () => currentRole,
      onRemitidosChanged: () => {
        changedCount += 1;
      },
    });

    await mockDoc.getElementById('gTabs').dispatchEvent({ type: 'click', target: remTabBtn });
    assert.equal(getActiveGestionTab(), 'remitidos');
    await loadRemitidosGestion(AUTH_ROLES.SUPERADMIN);

    assert.equal(mockDoc.getElementById('btnGestionAdd').classList.contains('is-hidden'), true);
    assert.equal(remTabBtn.textContent, '2');
    const listHtml = mockDoc.getElementById('gList').innerHTML;
    assert.equal(listHtml.includes('<script>'), false);
    assert.match(listHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(listHtml, /EV-F-0000011/);
    assert.match(listHtml, /EV-F-0000012/);
    assert.match(listHtml, /Oculto/);

    // Filter to Ocultos
    const hiddenChip = mockDoc
      .getElementById('gList')
      .querySelectorAll('[data-rem-vis]')
      .find((b) => b.dataset.remVis === 'hidden');
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: hiddenChip });
    assert.equal(mockDoc.getElementById('gList').innerHTML.includes('EV-F-0000012'), true);
    assert.equal(mockDoc.getElementById('gList').innerHTML.includes('EV-F-0000011'), false);

    // Back to Todos
    const allChip = mockDoc
      .getElementById('gList')
      .querySelectorAll('[data-rem-vis]')
      .find((b) => b.dataset.remVis === 'all');
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: allChip });

    // Edit item 11 via modal
    const editBtn11 = mockDoc
      .getElementById('gList')
      .querySelectorAll('[data-rem-gestion-edit]')
      .find((b) => b.dataset.remGestionEdit === '11');
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: editBtn11 });
    assert.equal(mockDoc.getElementById('remitidoEditModal').classList.contains('show'), true);
    mockDoc.getElementById('reTecnico').value = '8';
    mockDoc.getElementById('reArea').value = 'Empalme Sur';
    mockDoc.getElementById('reEstado').value = 'EN_PROCESO';
    mockDoc.getElementById('reObsArea').value = 'Revisado por superadmin';
    await mockDoc.getElementById('btnGuardarRemitidoEdit').click();

    const putEdit = calls.find((c) => c.method === 'PUT' && c.url.includes('/derivaciones/11'));
    assert.ok(putEdit);
    assert.equal(putEdit.body.tecnicoUsuarioId, 8);
    assert.equal(putEdit.body.areaDerivada, 'Empalme Sur');
    assert.equal(putEdit.body.estado, 'EN_PROCESO');
    assert.equal(putEdit.body.observacionArea, 'Revisado por superadmin');
    assert.equal(mockDoc.getElementById('remitidoEditModal').classList.contains('show'), false);

    // Toggle hide on item 11
    const hideBtn11 = mockDoc
      .getElementById('gList')
      .querySelectorAll('[data-rem-gestion-toggle-hidden]')
      .find((b) => b.dataset.remGestionToggleHidden === '11');
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: hideBtn11 });
    const putHide = calls.filter((c) => c.method === 'PUT' && c.url.includes('/derivaciones/11')).at(-1);
    assert.deepEqual(putHide.body, { oculto: true });

    // Delete item 12
    const delBtn12 = mockDoc
      .getElementById('gList')
      .querySelectorAll('[data-rem-gestion-delete]')
      .find((b) => b.dataset.remGestionDelete === '12');
    await mockDoc.getElementById('gList').dispatchEvent({ type: 'click', target: delBtn12 });
    assert.equal(calls.some((c) => c.method === 'DELETE' && c.url.includes('/derivaciones/12')), true);
    assert.equal(remTabBtn.textContent, '1');
    assert.equal(changedCount, 3);
  });
});
