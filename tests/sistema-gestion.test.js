import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_ROLES } from '../js/config.js';
import { clearSession, createSession } from '../js/services/auth.js';
import { store } from '../js/state/store.js';
import {
  getActiveGestionTab,
  initGestionView,
  renderGestionView,
  setActiveGestionTab,
} from '../js/ui/gestionView.js';
import {
  SYSTEM_CONFIRMATION_PHRASE,
  closeSystemTeardownModal,
  initSistemaGestion,
  loadSistemaIntegrations,
  loadSistemaTeardownStatus,
  openSystemTeardownModal,
  renderSistemaGestion,
  resetSistemaGestionState,
} from '../js/ui/sistemaGestion.js';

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
    if (/\sdisabled(?:\s|=|$)/i.test(` ${attrsStr}`)) {
      btn.disabled = true;
    }
    const classMatch = /class="([^"]*)"/i.exec(attrsStr);
    if (classMatch) btn.className = unescapeAttr(classMatch[1]);
    const attrRe = /data-([a-z0-9-]+)(?:="([^"]*)")?/gi;
    let attrMatch;
    while ((attrMatch = attrRe.exec(attrsStr)) !== null) {
      const camel = attrMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      btn.dataset[camel] = attrMatch[2] !== undefined ? unescapeAttr(attrMatch[2]) : '';
    }
    nodes.push(btn);
  }
  return nodes;
}

function createMockEl(tagName = 'div', id = '', initialClasses = []) {
  const listeners = new Map();
  let _innerHTML = '';
  let _value = '';
  let _className = initialClasses.join(' ');

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    dataset: {},
    style: {},
    disabled: false,
    checked: false,
    children: [],
    parentNode: null,
    classList: createClassList(initialClasses),
    _parsedButtons: [],
    textContent: '',
    set className(val) {
      _className = String(val || '');
      el.classList = createClassList(_className.split(/\s+/).filter(Boolean));
    },
    get className() {
      return _className;
    },
    set innerHTML(val) {
      _innerHTML = String(val ?? '');
      el.children = [];
      el._parsedButtons = parseButtonsFromHtml(_innerHTML, el);
    },
    get innerHTML() {
      return _innerHTML;
    },
    get value() {
      return _value;
    },
    set value(v) {
      _value = String(v ?? '');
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
    async dispatchEvent(evt = {}) {
      const event = { ...evt, target: evt.target || el, preventDefault() {} };
      for (const fn of listeners.get(event.type) || []) {
        await fn(event);
      }
    },
    async click() {
      await el.dispatchEvent({ type: 'click', target: el });
    },
    async input(val) {
      if (val !== undefined) el.value = val;
      await el.dispatchEvent({ type: 'input', target: el });
    },
    focus() {},
    setAttribute() {},
    closest(sel) {
      let node = el;
      while (node) {
        if (sel === '[data-g-tab]' && node.dataset?.gTab !== undefined) return node;
        if (sel === '[data-sistema-refresh]' && node.dataset?.sistemaRefresh !== undefined) return node;
        if (sel === '[data-sistema-open-teardown]' && node.dataset?.sistemaOpenTeardown !== undefined) return node;
        if (sel === '[data-sistema-toggle-all]' && node.dataset?.sistemaToggleAll !== undefined) return node;
        if (sel === '[data-sistema-toggle-service]' && node.dataset?.sistemaToggleService !== undefined) return node;
        if (sel === '[data-sistema-integrations-refresh]' && node.dataset?.sistemaIntegrationsRefresh !== undefined) return node;
        node = node.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-sistema-open-teardown]') {
        return el._parsedButtons.filter((b) => b.dataset.sistemaOpenTeardown !== undefined);
      }
      if (sel === '[data-sistema-refresh]') {
        return el._parsedButtons.filter((b) => b.dataset.sistemaRefresh !== undefined);
      }
      if (sel === '[data-sistema-toggle-all]') {
        return el._parsedButtons.filter((b) => b.dataset.sistemaToggleAll !== undefined);
      }
      if (sel === '[data-sistema-toggle-service]') {
        return el._parsedButtons.filter((b) => b.dataset.sistemaToggleService !== undefined);
      }
      if (sel === '[data-sistema-integrations-refresh]') {
        return el._parsedButtons.filter((b) => b.dataset.sistemaIntegrationsRefresh !== undefined);
      }
      return [];
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
  };
  return el;
}

function createSistemaDom() {
  const searchBar = createMockEl('div', '', ['gestion-search-bar']);
  const els = new Map([
    ['gTabs', createMockEl('div', 'gTabs')],
    ['gSectionTitle', createMockEl('h2', 'gSectionTitle')],
    ['gSectionSubtitle', createMockEl('p', 'gSectionSubtitle')],
    ['gSearch', createMockEl('input', 'gSearch')],
    ['btnGestionAdd', createMockEl('button', 'btnGestionAdd')],
    ['gList', createMockEl('div', 'gList')],
    ['systemTeardownModal', createMockEl('div', 'systemTeardownModal', ['sheet'])],
    ['stTargetEmail', createMockEl('strong', 'stTargetEmail')],
    ['stExpectedPhrase', createMockEl('code', 'stExpectedPhrase')],
    ['stConfirmText', createMockEl('input', 'stConfirmText')],
    ['stSuperadminClave', createMockEl('input', 'stSuperadminClave')],
    ['stModalStatus', createMockEl('div', 'stModalStatus', ['teardown-modal-status'])],
    ['btnConfirmSystemTeardown', createMockEl('button', 'btnConfirmSystemTeardown')],
    ['btnCancelSystemTeardown', createMockEl('button', 'btnCancelSystemTeardown')],
    ['btnCloseSystemTeardownModal', createMockEl('button', 'btnCloseSystemTeardownModal')],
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
    ['sistema', true],
  ];
  const gTabs = els.get('gTabs');
  for (const [key, superOnly] of tabConfigs) {
    const btn = createMockEl('button', '', key === 'analistas' ? ['active'] : []);
    btn.dataset.gTab = key;
    if (key !== 'sistema') {
      btn.dataset.gcount = key;
    }
    if (superOnly) {
      btn.dataset.superadminOnly = 'true';
      btn.classList.add('is-hidden');
    }
    gTabs.appendChild(btn);
  }

  const docListeners = new Map();
  return {
    getElementById: (id) => els.get(id) ?? null,
    createElement: (tag) => createMockEl(tag),
    querySelectorAll: (sel) => {
      if (sel === '#gTabs [data-gcount]' || sel === '#gTabs [data-g-tab]') {
        return gTabs.children;
      }
      return [];
    },
    querySelector: (sel) => {
      if (sel === '.gestion-search-bar') return searchBar;
      if (sel === '#gTabs [data-g-tab].active') {
        return gTabs.children.find((b) => b.classList.contains('active')) || null;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };
}

function buildStatusPayload({ ready = true, missingSecrets = [] } = {}) {
  return {
    ok: true,
    ready,
    confirmationPhrase: SYSTEM_CONFIRMATION_PHRASE,
    targetEmail: 'indriagodiego6@gmail.com',
    rootFolderName: 'Respaldos Registro-NOC',
    workerName: 'registro-noc',
    missingSecrets,
    checks: {
      drive: {
        ok: !missingSecrets.some((s) => s.startsWith('GOOGLE_DRIVE_')),
        targetEmail: 'indriagodiego6@gmail.com',
        rootFolderName: 'Respaldos Registro-NOC',
      },
      cloudflare: {
        ok: !missingSecrets.some((s) => s.startsWith('CLOUDFLARE_')),
        workerName: 'registro-noc',
      },
      snapshot: {
        ok: true,
        fileCount: 120,
        compressedBytes: 512000,
      },
      database: {
        ok: true,
        kvBound: true,
      },
    },
    inventory: {
      tableCount: 12,
      totalRows: 450,
      kvKeyCount: 3,
    },
  };
}

const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
const origSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
const origFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');

let mockDoc = createSistemaDom();
Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: createMemoryStorage() });

after(() => {
  clearSession();
  if (origDoc) Object.defineProperty(globalThis, 'document', origDoc);
  else delete globalThis.document;
  if (origSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', origSessionStorage);
  else delete globalThis.sessionStorage;
  if (origFetch) Object.defineProperty(globalThis, 'fetch', origFetch);
  else delete globalThis.fetch;
});

function setSuperadminSession() {
  createSession({
    token: 'tok-super',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: { id: 1, nombre: 'Superadmin', rol: 'superadmin' },
  });
}

describe('Sistema Gestión & Teardown Integration', () => {
  beforeEach(() => {
    mockDoc = createSistemaDom();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: mockDoc });
    clearSession();
    store.apiBaseUrl = 'api';
    resetSistemaGestionState();
  });

  it('1. prevents admin from activating sistema tab or opening systemTeardownModal', () => {
    let activeRole = AUTH_ROLES.ADMIN;
    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });

    setActiveGestionTab('sistema');
    assert.equal(getActiveGestionTab(), 'analistas');
    assert.equal(openSystemTeardownModal(AUTH_ROLES.ADMIN), false);
    assert.equal(mockDoc.getElementById('systemTeardownModal').classList.contains('show'), false);
  });

  it('2. renders checklist, inventory, target email and disables open button with missingSecrets when ready: false', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify(
          buildStatusPayload({
            ready: false,
            missingSecrets: ['GOOGLE_DRIVE_REFRESH_TOKEN', 'CLOUDFLARE_API_TOKEN'],
          })
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });

    setActiveGestionTab('sistema');
    assert.equal(getActiveGestionTab(), 'sistema');
    await loadSistemaTeardownStatus(activeRole);
    renderGestionView();

    const gList = mockDoc.getElementById('gList');
    assert.match(gList.innerHTML, /indriagodiego6@gmail\.com/);
    assert.match(gList.innerHTML, /12 tablas/);
    assert.match(gList.innerHTML, /450 filas/);
    assert.match(gList.innerHTML, /3 claves KV/);
    assert.match(gList.innerHTML, /GOOGLE_DRIVE_REFRESH_TOKEN/);
    assert.match(gList.innerHTML, /CLOUDFLARE_API_TOKEN/);

    const openBtn = gList.querySelector('[data-sistema-open-teardown]');
    assert.ok(openBtn);
    assert.equal(openBtn.disabled, true);
    assert.equal(openSystemTeardownModal(activeRole), false);
    assert.equal(mockDoc.getElementById('btnGestionAdd').classList.contains('is-hidden'), true);
    assert.equal(mockDoc.querySelector('.gestion-search-bar').classList.contains('is-hidden'), true);
  });

  it('3. keeps confirm button disabled until confirmText matches exact phrase and clave is non-empty', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    globalThis.fetch = async () =>
      new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });
    setActiveGestionTab('sistema');
    await loadSistemaTeardownStatus(activeRole);

    assert.equal(openSystemTeardownModal(activeRole), true);
    const modal = mockDoc.getElementById('systemTeardownModal');
    const confirmInput = mockDoc.getElementById('stConfirmText');
    const claveInput = mockDoc.getElementById('stSuperadminClave');
    const confirmBtn = mockDoc.getElementById('btnConfirmSystemTeardown');

    assert.equal(modal.classList.contains('show'), true);
    assert.equal(confirmBtn.disabled, true);

    await confirmInput.input('eliminar todo registro-noc');
    await claveInput.input('31241');
    assert.equal(confirmBtn.disabled, true);

    await confirmInput.input('ELIMINAR TODO REGISTRO-NOC');
    await claveInput.input('');
    assert.equal(confirmBtn.disabled, true);

    await claveInput.input('31241');
    assert.equal(confirmBtn.disabled, false);
  });

  it('4. posts backup-and-destroy, calls onSystemDestroyed, preserves .teardown-result-card and renders Drive link', async () => {
    let activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    const fetchCalls = [];
    let destroyedPayload = null;
    const driveUrl = 'https://drive.google.com/drive/folders/abc123backup';

    globalThis.fetch = async (url, opts = {}) => {
      fetchCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
      if (String(url).includes('/system/backup-and-destroy')) {
        return new Response(
          JSON.stringify({
            ok: true,
            backup: {
              targetEmail: 'indriagodiego6@gmail.com',
              folderName: 'respaldo-2026-12-21',
              folderUrl: driveUrl,
              files: [{ name: 'd1-dump.sql', size: 2048, md5: 'deadbeef' }],
            },
            teardown: {
              kvDeletedKeys: 3,
              d1DroppedTables: 12,
              workerName: 'registro-noc',
              workerDeleted: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({
      getRole: () => activeRole,
      onSystemDestroyed: (result) => {
        destroyedPayload = result;
        activeRole = '';
        clearSession();
        resetSistemaGestionState({ preserveDestroyedResult: true });
      },
    });

    setActiveGestionTab('sistema');
    await loadSistemaTeardownStatus(activeRole);
    openSystemTeardownModal(activeRole);

    await mockDoc.getElementById('stConfirmText').input('ELIMINAR TODO REGISTRO-NOC');
    await mockDoc.getElementById('stSuperadminClave').input('clave-super-secret');
    await mockDoc.getElementById('btnConfirmSystemTeardown').click();

    const postCall = fetchCalls.find(
      (c) => c.method === 'POST' && c.url.includes('/system/backup-and-destroy')
    );
    assert.ok(postCall);
    assert.deepEqual(JSON.parse(postCall.body), {
      confirmText: 'ELIMINAR TODO REGISTRO-NOC',
      clave: 'clave-super-secret',
    });

    assert.ok(destroyedPayload);
    assert.equal(destroyedPayload.backup.folderUrl, driveUrl);

    // Ensure preserved card renders immediately after session clear (no role/session)
    const gList = mockDoc.getElementById('gList');
    assert.match(gList.innerHTML, /teardown-result-card/);
    assert.match(gList.innerHTML, /https:\/\/drive\.google\.com\/drive\/folders\/abc123backup/);
    assert.match(gList.innerHTML, /indriagodiego6@gmail\.com/);
    assert.equal(mockDoc.getElementById('gSectionTitle').textContent, 'Sistema · Respaldo y desmantelamiento');
    assert.match(mockDoc.getElementById('gSectionSubtitle').textContent, /indriagodiego6@gmail\.com/);

    // Ensure renderGestionView() also keeps sistema tab and preserved card after session clear
    renderGestionView();
    assert.equal(getActiveGestionTab(), 'sistema');
    assert.match(gList.innerHTML, /teardown-result-card/);
    assert.match(gList.innerHTML, /https:\/\/drive\.google\.com\/drive\/folders\/abc123backup/);
  });

  it('5. displays safe message and keeps modal open when destructiveStepReached === false', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    globalThis.fetch = async (url) => {
      if (String(url).includes('/system/backup-and-destroy')) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: 'DRIVE_UPLOAD_FAILED',
            error: 'Fallo al subir archivo a Drive',
            details: { destructiveStepReached: false },
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });
    setActiveGestionTab('sistema');
    await loadSistemaTeardownStatus(activeRole);
    openSystemTeardownModal(activeRole);

    await mockDoc.getElementById('stConfirmText').input('ELIMINAR TODO REGISTRO-NOC');
    await mockDoc.getElementById('stSuperadminClave').input('clave-super');
    await mockDoc.getElementById('btnConfirmSystemTeardown').click();

    const modal = mockDoc.getElementById('systemTeardownModal');
    const status = mockDoc.getElementById('stModalStatus');
    assert.equal(modal.classList.contains('show'), true);
    assert.match(status.innerHTML, /No se eliminó ningún dato ni el despliegue\./);
    assert.equal(mockDoc.getElementById('btnCancelSystemTeardown').disabled, false);
    assert.equal(mockDoc.getElementById('btnConfirmSystemTeardown').disabled, false);
  });

  it('6. handles TEARDOWN_PARTIAL_FAILURE with Drive link and ambiguous network error without claiming no data was deleted', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    const partialUrl = 'https://drive.google.com/drive/folders/partial999';
    let mode = 'ambiguous';

    globalThis.fetch = async (url) => {
      if (String(url).includes('/system/backup-and-destroy')) {
        if (mode === 'partial') {
          return new Response(
            JSON.stringify({
              ok: false,
              code: 'TEARDOWN_PARTIAL_FAILURE',
              error: 'No se pudo eliminar el Worker',
              details: {
                destructiveStepReached: true,
                failedStep: 'worker_delete',
                backup: { folderUrl: partialUrl, targetEmail: 'indriagodiego6@gmail.com' },
                partialTeardown: { kvDeletedKeys: 2, d1DroppedTables: 18, workerDeleted: false },
              },
            }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new TypeError('Failed to fetch');
      }
      return new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });
    setActiveGestionTab('sistema');
    await loadSistemaTeardownStatus(activeRole);
    openSystemTeardownModal(activeRole);

    await mockDoc.getElementById('stConfirmText').input('ELIMINAR TODO REGISTRO-NOC');
    await mockDoc.getElementById('stSuperadminClave').input('clave-super');
    await mockDoc.getElementById('btnConfirmSystemTeardown').click();

    const status = mockDoc.getElementById('stModalStatus');
    assert.doesNotMatch(status.innerHTML, /No se eliminó ningún dato/);
    assert.match(status.innerHTML, /No se pudo confirmar/);

    mode = 'partial';
    await mockDoc.getElementById('btnConfirmSystemTeardown').click();
    assert.doesNotMatch(status.innerHTML, /No se eliminó ningún dato/);
    assert.match(status.innerHTML, new RegExp(partialUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(mockDoc.getElementById('btnConfirmSystemTeardown').disabled, true);

    // Al cerrar el modal, el enlace de Drive y el estado parcial deben seguir visibles en #gList
    closeSystemTeardownModal();
    const gList = mockDoc.getElementById('gList');
    assert.match(gList.innerHTML, new RegExp(partialUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(gList.innerHTML, /indriagodiego6@gmail\.com/);
    assert.doesNotMatch(gList.innerHTML, /data-sistema-open-teardown/);
  });

  it('7. restores .gestion-search-bar visibility when switching back from sistema to analistas', () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({ getRole: () => activeRole });

    const searchBar = mockDoc.querySelector('.gestion-search-bar');
    setActiveGestionTab('sistema');
    renderGestionView();
    assert.equal(searchBar.classList.contains('is-hidden'), true);

    setActiveGestionTab('analistas');
    renderGestionView();
    assert.equal(searchBar.classList.contains('is-hidden'), false);
  });

  it('8. verifies index.html contains sistema tab, teardown modal, target email and controls', () => {
    const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.match(html, /data-g-tab="sistema"\s+data-superadmin-only="true"/);
    assert.match(html, /id="systemTeardownModal"/);
    assert.match(html, /id="stTargetEmail"[^>]*>indriagodiego6@gmail\.com</);
    assert.match(html, /id="stConfirmText"/);
    assert.match(html, /id="stSuperadminClave"/);
    assert.match(html, /id="btnConfirmSystemTeardown"/);
  });

  it('9. renders master and individual integration toggles and calls PUT /system/integrations', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    let controls = {
      ok: true,
      allEnabled: true,
      allDisabled: false,
      integrations: {
        saeplus: { enabled: true, updatedAt: null, updatedBy: null },
        adminolt: { enabled: true, updatedAt: null, updatedBy: null },
        smartolt: { enabled: true, updatedAt: null, updatedBy: null },
      },
    };
    const putBodies = [];
    const callbackEvents = [];

    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes('/system/integrations')) {
        if (opts.method === 'PUT') {
          const parsed = JSON.parse(opts.body);
          putBodies.push(parsed);
          if (typeof parsed.enabled === 'boolean') {
            controls = {
              ok: true,
              allEnabled: parsed.enabled,
              allDisabled: !parsed.enabled,
              integrations: {
                saeplus: { enabled: parsed.enabled, updatedAt: '2026-12-21 10:00:00', updatedBy: 'Superadmin' },
                adminolt: { enabled: parsed.enabled, updatedAt: '2026-12-21 10:00:00', updatedBy: 'Superadmin' },
                smartolt: { enabled: parsed.enabled, updatedAt: '2026-12-21 10:00:00', updatedBy: 'Superadmin' },
              },
            };
          } else if (parsed.services) {
            const nextMap = { ...controls.integrations };
            for (const [k, v] of Object.entries(parsed.services)) {
              nextMap[k] = { enabled: v, updatedAt: '2026-12-21 10:05:00', updatedBy: 'Superadmin' };
            }
            const vals = Object.values(nextMap).map((x) => x.enabled);
            controls = {
              ok: true,
              allEnabled: vals.every(Boolean),
              allDisabled: vals.every((x) => !x),
              integrations: nextMap,
            };
          }
        }
        return new Response(JSON.stringify(controls), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    initGestionView({ getRole: () => activeRole });
    initSistemaGestion({
      getRole: () => activeRole,
      onIntegrationsChanged: (next) => callbackEvents.push(next),
    });

    setActiveGestionTab('sistema');
    await loadSistemaIntegrations(activeRole);
    renderGestionView();

    const gList = mockDoc.getElementById('gList');
    assert.match(gList.innerHTML, /Desactivar SaePlus, SmartOLT y AdminOLT/);

    // Click master disable button
    const disableAllBtn = gList.querySelector('[data-sistema-toggle-all]');
    assert.ok(disableAllBtn);
    assert.equal(disableAllBtn.dataset.sistemaToggleAll, 'disable');
    await gList.dispatchEvent({ type: 'click', target: disableAllBtn });

    assert.deepEqual(putBodies[0], { enabled: false });
    assert.equal(callbackEvents.length, 1);
    assert.equal(callbackEvents[0].allDisabled, true);
    assert.match(gList.innerHTML, /Reactivar SaePlus, SmartOLT y AdminOLT/);

    // Click individual SmartOLT enable button -> mixed state
    const smartBtn = gList
      .querySelectorAll('[data-sistema-toggle-service]')
      .find((b) => b.dataset.sistemaToggleService === 'smartolt');
    assert.ok(smartBtn);
    assert.equal(smartBtn.dataset.nextEnabled, '1');
    await gList.dispatchEvent({ type: 'click', target: smartBtn });

    assert.deepEqual(putBodies[1], { services: { smartolt: true } });
    assert.equal(callbackEvents.length, 2);
    assert.equal(callbackEvents[1].allEnabled, false);
    assert.equal(callbackEvents[1].allDisabled, false);
    assert.match(gList.innerHTML, /Reactivar todas/);
    assert.match(gList.innerHTML, /Desactivar todas/);

    // Click master enable button
    const enableAllBtn = gList
      .querySelectorAll('[data-sistema-toggle-all]')
      .find((b) => b.dataset.sistemaToggleAll === 'enable');
    assert.ok(enableAllBtn);
    await gList.dispatchEvent({ type: 'click', target: enableAllBtn });

    assert.deepEqual(putBodies[2], { enabled: true });
    assert.equal(callbackEvents[2].allEnabled, true);
  });

  it('10. does not overwrite Analistas view when preloading integrations and teardown status in background', async () => {
    const activeRole = AUTH_ROLES.SUPERADMIN;
    setSuperadminSession();
    const prevAnalistas = store.catalogs?.analistas;
    store.catalogs.analistas = [{ id: 1, nombre: 'Ana Prueba' }];

    globalThis.fetch = async (url) => {
      if (String(url).includes('/system/integrations')) {
        return new Response(
          JSON.stringify({
            ok: true,
            services: {
              saeplus: { enabled: true, disabledAt: null, updatedByNombre: null },
              smartolt: { enabled: true, disabledAt: null, updatedByNombre: null },
              adminolt: { enabled: true, disabledAt: null, updatedByNombre: null },
            },
            allEnabled: true,
            allDisabled: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(buildStatusPayload({ ready: true })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    try {
      initGestionView({ getRole: () => activeRole });
      initSistemaGestion({ getRole: () => activeRole });
      setActiveGestionTab('analistas');
      renderGestionView();

      await Promise.all([
        loadSistemaIntegrations(activeRole),
        loadSistemaTeardownStatus(activeRole),
      ]);

      assert.equal(getActiveGestionTab(), 'analistas');
      assert.equal(mockDoc.getElementById('gSectionTitle').textContent, 'Analistas');
      const gList = mockDoc.getElementById('gList');
      assert.match(gList.innerHTML, /Ana Prueba/);
      assert.doesNotMatch(gList.innerHTML, /teardown-status-card/);
      assert.doesNotMatch(gList.innerHTML, /danger-zone-card/);
      assert.doesNotMatch(gList.innerHTML, /integrations-control-card/);

      setActiveGestionTab('sistema');
      renderGestionView();
      assert.equal(getActiveGestionTab(), 'sistema');
      assert.match(gList.innerHTML, /Pre-requisitos e inventario/);
      assert.match(gList.innerHTML, /Control temporal de integraciones/);
    } finally {
      store.catalogs.analistas = prevAnalistas;
    }
  });
});
