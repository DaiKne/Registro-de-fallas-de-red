import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import worker from '../worker/index.js';
import { createD1Mock } from './helpers/d1Mock.js';
import {
  DEFAULT_API_BASE,
  STORAGE_KEY,
  TECNICO_AUTH_STORAGE_KEY,
} from '../js/config.js';
import {
  bootstrapTecnicos,
  extractCoordinatesList,
  getTecnicoSessionState,
  parseGoogleMapsUrl,
  resetTecnicoPortalState,
} from '../js/tecnicos.js';
import {
  TecnicoApiError,
  fetchTecnicoDerivaciones,
  fetchTecnicoMe,
  loginTecnico,
  updateTecnicoDerivacion,
} from '../js/services/tecnicoApi.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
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
    _set: set,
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

function createMockElement(tagName = 'div', id = '', initialClasses = []) {
  const attrs = new Map();
  const listeners = new Map();
  let _innerHTML = '';
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    id,
    type: tagName === 'input' ? 'text' : '',
    value: '',
    disabled: false,
    hidden: false,
    dataset: {},
    style: {},
    classList: createClassList(initialClasses),
    _parsedButtons: [],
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
    set innerHTML(val) {
      _innerHTML = String(val ?? '');
      el._parsedButtons = [];
      const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
      let match;
      while ((match = btnRe.exec(_innerHTML)) !== null) {
        const attrsStr = match[1] || '';
        const btn = createMockElement('button');
        const classMatch = /class="([^"]*)"/i.exec(attrsStr);
        if (classMatch) btn.className = unescapeAttr(classMatch[1]);
        const attrRe = /data-([a-z0-9-]+)="([^"]*)"/gi;
        let attrMatch;
        while ((attrMatch = attrRe.exec(attrsStr)) !== null) {
          const camel = attrMatch[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          btn.dataset[camel] = unescapeAttr(attrMatch[2]);
        }
        el._parsedButtons.push(btn);
      }
    },
    get innerHTML() {
      return _innerHTML;
    },
    set textContent(val) {
      _textContent = String(val ?? '');
      _innerHTML = _textContent;
    },
    get textContent() {
      return _textContent;
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
      if (name === 'type') el.type = String(val);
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
    async dispatchEvent(event) {
      const evt = event || {};
      if (!evt.target) evt.target = el;
      if (!evt.currentTarget) evt.currentTarget = el;
      if (!evt.preventDefault) evt.preventDefault = () => {};
      const list = listeners.get(evt.type) || [];
      for (const fn of list) {
        await fn(evt);
      }
    },
    focus() {},
    scrollIntoView() {},
    querySelectorAll(selector) {
      const actionMatch = /^\[data-tec-action="([^"]+)"\]$/.exec(selector);
      if (actionMatch) {
        return el._parsedButtons.filter((b) => b.dataset.tecAction === actionMatch[1]);
      }
      if (selector === '.tec-btn-confirm') {
        return el._parsedButtons.filter(
          (b) => b.dataset.tecAction === 'confirm' || b.classList.contains('tec-btn-confirm')
        );
      }
      if (selector === '.tec-btn-finalize') {
        return el._parsedButtons.filter(
          (b) => b.dataset.tecAction === 'finalize' || b.classList.contains('tec-btn-finalize')
        );
      }
      if (selector === '.tec-btn-comment') {
        return el._parsedButtons.filter(
          (b) => b.dataset.tecAction === 'comment' || b.classList.contains('tec-btn-comment')
        );
      }
      if (selector === '[data-tec-notif-id]') {
        return el._parsedButtons.filter((b) => b.dataset.tecNotifId !== undefined);
      }
      if (selector === '[data-tec-filter]') {
        return el._parsedButtons.filter((b) => b.dataset.tecFilter !== undefined);
      }
      return [];
    },
    querySelector(selector) {
      const idMatch = /^\[data-derivacion-id="(\d+)"\]$/.exec(selector);
      if (idMatch) {
        return _innerHTML.includes(`data-derivacion-id="${idMatch[1]}"`)
          ? createMockElement('article')
          : null;
      }
      return null;
    },
  };
  return el;
}

function createPortalDom() {
  const elements = new Map([
    ['tecAuthGate', createMockElement('div', 'tecAuthGate')],
    ['tecAuthForm', createMockElement('form', 'tecAuthForm')],
    ['tecPinInput', createMockElement('input', 'tecPinInput')],
    ['btnTecTogglePin', createMockElement('button', 'btnTecTogglePin')],
    ['tecAuthError', createMockElement('div', 'tecAuthError', ['is-hidden'])],
    ['btnTecSubmit', createMockElement('button', 'btnTecSubmit')],
    ['tecApp', createMockElement('div', 'tecApp', ['is-hidden'])],
    ['tecUserName', createMockElement('span', 'tecUserName')],
    ['tecUserArea', createMockElement('span', 'tecUserArea')],
    ['btnTecPush', createMockElement('button', 'btnTecPush')],
    ['tecPushStatusText', createMockElement('span', 'tecPushStatusText')],
    ['tecNotifWrap', createMockElement('div', 'tecNotifWrap')],
    ['btnTecNotif', createMockElement('button', 'btnTecNotif')],
    ['tecNotifBadge', createMockElement('span', 'tecNotifBadge', ['is-hidden'])],
    ['tecNotifPanel', createMockElement('div', 'tecNotifPanel')],
    ['btnTecNotifClear', createMockElement('button', 'btnTecNotifClear', ['is-hidden'])],
    ['tecNotifList', createMockElement('div', 'tecNotifList')],
    ['btnTecRefresh', createMockElement('button', 'btnTecRefresh')],
    ['btnTecTheme', createMockElement('button', 'btnTecTheme')],
    ['btnTecLogout', createMockElement('button', 'btnTecLogout')],
    ['tecIosPushHint', createMockElement('div', 'tecIosPushHint', ['is-hidden'])],
    ['tecChips', createMockElement('div', 'tecChips')],
    ['btnTecViewList', createMockElement('button', 'btnTecViewList', ['active'])],
    ['btnTecViewMap', createMockElement('button', 'btnTecViewMap')],
    ['tecMapCount', createMockElement('span', 'tecMapCount')],
    ['tecSearch', createMockElement('input', 'tecSearch')],
    ['tecList', createMockElement('div', 'tecList')],
    ['tecMapSection', createMockElement('section', 'tecMapSection', ['is-hidden'])],
    ['tecMapCanvas', createMockElement('div', 'tecMapCanvas')],
    ['tecMapEmpty', createMockElement('div', 'tecMapEmpty', ['is-hidden'])],
    ['tecMapUnmapped', createMockElement('div', 'tecMapUnmapped', ['is-hidden'])],
    ['btnTecMapFit', createMockElement('button', 'btnTecMapFit')],
    ['tecCommentModal', createMockElement('div', 'tecCommentModal', ['is-hidden'])],
    ['tcTitle', createMockElement('h2', 'tcTitle')],
    ['tcBase', createMockElement('div', 'tcBase')],
    ['tcObs', createMockElement('textarea', 'tcObs')],
    ['tcError', createMockElement('div', 'tcError', ['is-hidden'])],
    ['btnCloseTecCommentModal', createMockElement('button', 'btnCloseTecCommentModal')],
    ['btnTecCancelComment', createMockElement('button', 'btnTecCancelComment')],
    ['btnTecSaveComment', createMockElement('button', 'btnTecSaveComment')],
    ['tecDetailModal', createMockElement('div', 'tecDetailModal', ['is-hidden'])],
    ['tdTitle', createMockElement('h2', 'tdTitle')],
    ['tdSubtitle', createMockElement('div', 'tdSubtitle')],
    ['tdMeta', createMockElement('div', 'tdMeta')],
    ['tdHistory', createMockElement('div', 'tdHistory', ['is-hidden'])],
    ['tdTicketPrev', createMockElement('div', 'tdTicketPrev')],
    ['btnCloseTecDetailModal', createMockElement('button', 'btnCloseTecDetailModal')],
    ['btnCloseTecDetailFooter', createMockElement('button', 'btnCloseTecDetailFooter')],
    ['btnTecCopyTicket', createMockElement('button', 'btnTecCopyTicket')],
    ['tecToast', createMockElement('div', 'tecToast', ['is-hidden'])],
  ]);

  const themeMeta = createMockElement('meta');
  themeMeta.setAttribute('name', 'theme-color');
  themeMeta.setAttribute('content', '#112236');

  const listeners = new Map();
  const body = createMockElement('body', '', ['auth-locked']);
  const docEl = createMockElement('html');

  return {
    body,
    documentElement: docEl,
    elements,
    title: 'Portal Técnicos · NOC Wave',
    visibilityState: 'visible',
    getElementById(id) {
      return elements.get(id) ?? null;
    },
    querySelector(sel) {
      if (sel === 'meta[name="theme-color"]') return themeMeta;
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    async dispatchEvent(event) {
      const evt = event || {};
      if (!evt.target) evt.target = docEl;
      for (const fn of listeners.get(evt.type) || []) {
        await fn(evt);
      }
    },
  };
}

function createWindowMock(initialHash = '') {
  const listeners = new Map();
  return {
    isSecureContext: true,
    location: { hash: initialHash, pathname: '/tecnicos', search: '?v=78' },
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    async dispatchHashChange(nextHash) {
      this.location.hash = nextHash;
      for (const fn of listeners.get('hashchange') || []) {
        await fn({ type: 'hashchange' });
      }
    },
  };
}

function makeFakePushKey() {
  return 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
}

function makeFakeBrowserSubscription(endpoint = 'https://push.example/sub/tec-1') {
  const p256dh = new Uint8Array(65);
  p256dh[0] = 0x04;
  p256dh[1] = 0x11;
  const auth = new Uint8Array(16).fill(0x22);
  return {
    endpoint,
    options: { applicationServerKey: null },
    getKey: (name) => (name === 'p256dh' ? p256dh.buffer : auth.buffer),
    unsubscribe: async () => true,
  };
}

describe('Technician Portal (/tecnicos)', () => {
  beforeEach(() => {
    resetTecnicoPortalState();
  });

  afterEach(() => {
    resetTecnicoPortalState();
  });

  it('1. routes GET /tecnicos and GET /tecnicos/ to /tecnicos.html in worker/index.js while preserving /index.html and /api/health', async () => {
    const assetCalls = [];
    const { db, close } = createD1Mock({ applyMigrations: true, applySeeds: true });
    const env = {
      DB: db,
      CORS_ALLOWED_ORIGINS: '*',
      ASSETS: {
        async fetch(req) {
          assetCalls.push(new URL(req.url).pathname);
          return new Response(`asset:${new URL(req.url).pathname}`, { status: 200 });
        },
      },
    };

    try {
      const tecRes = await worker.fetch(new Request('https://registro-noc.workers.dev/tecnicos'), env);
      assert.equal(tecRes.status, 200);
      assert.equal(await tecRes.text(), 'asset:/tecnicos.html');

      const tecSlashRes = await worker.fetch(new Request('https://registro-noc.workers.dev/tecnicos/'), env);
      assert.equal(tecSlashRes.status, 307);
      assert.equal(tecSlashRes.headers.get('Location'), 'https://registro-noc.workers.dev/tecnicos');

      const indexRes = await worker.fetch(new Request('https://registro-noc.workers.dev/index.html'), env);
      assert.equal(indexRes.status, 200);
      assert.equal(await indexRes.text(), 'asset:/index.html');

      assert.deepEqual(assetCalls, ['/tecnicos.html', '/index.html']);

      const healthRes = await worker.fetch(new Request('https://registro-noc.workers.dev/api/health'), env);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.ok, true);

      // Simulate Cloudflare Assets default auto-trailing-slash: /tecnicos.html -> 307 Location: /tecnicos, /tecnicos -> 200
      const autoSlashAssetsEnv = {
        ...env,
        ASSETS: {
          async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === '/tecnicos.html') {
              return new Response('', { status: 307, headers: { Location: '/tecnicos' } });
            }
            if (p === '/tecnicos') {
              return new Response('<html>tecnicos-ok</html>', { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
      };
      const prodTecRes = await worker.fetch(new Request('https://registro-noc.workers.dev/tecnicos'), autoSlashAssetsEnv);
      assert.equal(prodTecRes.status, 200);
      assert.equal(await prodTecRes.text(), '<html>tecnicos-ok</html>');

      const prodTecSlashRes = await worker.fetch(new Request('https://registro-noc.workers.dev/tecnicos/'), autoSlashAssetsEnv);
      assert.equal(prodTecSlashRes.status, 307);
      assert.equal(prodTecSlashRes.headers.get('Location'), 'https://registro-noc.workers.dev/tecnicos');

      const cfConfigSrc = fs.readFileSync(path.join(process.cwd(), 'cloudflare.config.ts'), 'utf8');
      assert.doesNotMatch(cfConfigSrc, /runWorkerFirst:\s*\[[^\]]*'\/tecnicos'/);
    } finally {
      close();
    }
  });

  it('2. static isolation audit: js/tecnicos.js, js/services/tecnicoApi.js, and tecnicos.html contain zero NOC references or hardcoded PINs', () => {
    const filesToAudit = [
      path.join(process.cwd(), 'js', 'tecnicos.js'),
      path.join(process.cwd(), 'js', 'services', 'tecnicoApi.js'),
      path.join(process.cwd(), 'tecnicos.html'),
    ];
    const forbiddenTokens = [
      'nocView',
      'adminOltView',
      'smartOltView',
      'liveView',
      'overviewView',
      'cierreView',
      'exportView',
      'gestionView',
      'ordenesSaeView',
      'remitidosView',
      'remitirModal',
      'pushNotifications',
      'state/store',
      'services/api',
      'services/auth',
      '/noc/ordenes',
      '/adminolt/status',
      '/smartolt/status',
      '/registros',
      '/catalogs',
      '/cierres',
      '/ordenes-sae',
    ];

    for (const filePath of filesToAudit) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const token of forbiddenTokens) {
        assert.equal(
          content.includes(token),
          false,
          `${path.basename(filePath)} must not reference "${token}"`
        );
      }
    }

    const html = fs.readFileSync(path.join(process.cwd(), 'tecnicos.html'), 'utf8');
    assert.equal(html.includes('wave123'), false);
    assert.equal(html.includes('wave2026'), false);
    assert.equal(html.includes('href="manifest-tecnicos.webmanifest"'), true);
    assert.equal(html.includes('src="js/version.js"'), true);
    assert.equal(html.includes('src="js/tecnicos.js?v=78"'), true);
    assert.equal(html.includes('href="css/components.css?v=78"'), true);
    assert.equal(html.includes('role="switch"'), true);
    assert.equal(/\bbtn\s+sec\b/.test(html), false, 'tecnicos.html must not use .btn.sec');
    assert.equal(/\bbtn\s+sm\b/.test(html), false, 'tecnicos.html must not use .btn.sm');
    assert.equal(html.includes('class="toast is-hidden"'), false, '#tecToast must not start with is-hidden');
    assert.equal(html.includes('leaflet@1.9.4/dist/leaflet.css'), true);
    assert.equal(html.includes('leaflet@1.9.4/dist/leaflet.js'), true);
    assert.equal(html.includes('id="tecCommentModal"'), true);
    assert.equal(html.includes('id="btnTecViewMap"'), true);
    assert.equal(html.includes('id="tecMapCanvas"'), true);

    // Unified notifications: topbar actions must expose only ONE notification bell (#btnTecNotif),
    // with Push activation toggle (#btnTecPush) nested inside #tecNotifPanel
    const topbarActionsMatch = html.match(/<div class="tec-topbar-actions">([\s\S]*?)<\/header>/);
    assert.ok(topbarActionsMatch);
    assert.equal((topbarActionsMatch[1].match(/#icon-bell/g) || []).length, 1);
    assert.match(topbarActionsMatch[1], /id="tecNotifPanel"[\s\S]*id="btnTecPush"/);

    const manifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'manifest-tecnicos.webmanifest'), 'utf8')
    );
    assert.equal(manifest.id, './tecnicos');
    assert.equal(manifest.start_url, './tecnicos');
    assert.equal(manifest.scope, './');
    assert.equal(manifest.icons.every((i) => i.src.startsWith('icons/')), true);
  });

  it('3. runtime isolation: login (rejecting NOC key), loading & polling only call technician/auth/push endpoints, escape XSS, and validate Maps URLs', async () => {
    assert.equal(
      parseGoogleMapsUrl('10.9577, -63.8697'),
      'https://www.google.com/maps?q=10.9577%2C-63.8697'
    );
    assert.equal(parseGoogleMapsUrl('-105.5, -63.8'), '');
    assert.equal(parseGoogleMapsUrl('javascript:alert(1)'), '');
    assert.equal(parseGoogleMapsUrl('Porlamar centro'), '');
    assert.equal(parseGoogleMapsUrl('95.5, 200.1'), '');

    const dom = createPortalDom();
    const win = createWindowMock();
    const storage = createMemoryStorage();
    const localStorageObj = createMemoryStorage();
    const fetchCalls = [];
    const pollIntervals = [];

    const derivacionesList = [
      {
        id: 101,
        idEvento: 'EV-I-0000101',
        estado: 'PENDIENTE',
        tipoFalla: '<script>alert(1)</script> Corte FO',
        fechaDerivacion: '2026-12-15T14:30:00Z',
        olt: 'OLT-CARUPANO <img src=x onerror=alert(1)>',
        tarjeta: '2',
        pon: '8',
        cajaNap: 'NAP-04',
        usuarios: 24,
        coordenadas: '10.9583, -63.8491',
        remitidoPor: 'David <b>Moro</b>',
        observacionDerivacion: 'Revisar empalme <svg onload=alert(1)>',
        registroAreaDerivada: null,
        observacionArea: '',
      },
        {
          id: 102,
          idEvento: 'EV-I-0000102',
          estado: 'RESUELTO',
          tipoFalla: 'Atenuación',
          fechaDerivacion: '2026-12-15T15:00:00Z',
          olt: 'HUB-BLUESKY',
          tarjeta: '1',
          pon: '3',
          cajaNap: 'NAP-09',
          usuarios: 5,
          coordenadas: 'javascript:alert(1)',
          remitidoPor: 'NOC Central',
          observacionDerivacion: 'Validar potencia',
          vistoAt: '2026-12-15 15:05:00',
          recibidoAt: '2026-12-15 15:20:00',
          registroAreaDerivada: '2026-12-15 15:20:00',
          observacionArea: 'En sitio <script>xss</script>',
        },
    ];

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      fetchCalls.push({ url: u, method: init.method || 'GET', body: init.body, headers: init.headers });
      if (u === 'api/auth/login') {
        const parsed = JSON.parse(init.body);
        assert.equal(parsed.scope, 'tecnico');
        if (parsed.clave === 'wave123') {
          return new Response(
            JSON.stringify({
              ok: false,
              code: 'INVALID_PORTAL_ROLE',
              error: 'Este portal es exclusivo para usuarios con rol técnico',
            }),
            { status: 403 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            token: 'tok-tech-1',
            user: { id: 7, nombre: 'Carlos Técnico', rol: 'tecnico', area: 'Planta Externa' },
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (u === 'api/tecnico/derivaciones/visto') {
        const parsed = JSON.parse(init.body);
        assert.deepEqual(parsed.ids, [101]);
        return new Response(
          JSON.stringify({ ok: true, updatedCount: 1, vistoAt: '2026-12-15 14:32:00' }),
          { status: 200 }
        );
      }
      if (u.startsWith('api/tecnico/derivaciones')) {
        assert.equal(init.headers?.Authorization, 'Bearer tok-tech-1');
        return new Response(
          JSON.stringify({
            ok: true,
            data: derivacionesList,
            stats: { total: 2, pendiente: 1, enProceso: 0, resuelto: 1 },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    };

    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    const fakeTimer = { unref() {} };
    let capturedPollFn = null;
    globalThis.setInterval = (fn, ms) => {
      pollIntervals.push(ms);
      capturedPollFn = fn;
      return fakeTimer;
    };
    globalThis.clearInterval = () => {};

    try {
      await bootstrapTecnicos({
        doc: dom,
        win,
        storage,
        localStorageObj,
        fetchImpl,
        navigatorObj: { userAgent: 'Mozilla/5.0' },
        NotificationApi: null,
      });

      // Attempt NOC key -> shows explicit portal error message
      dom.getElementById('tecPinInput').value = 'wave123';
      await dom.getElementById('tecAuthForm').dispatchEvent({ type: 'submit' });
      assert.equal(
        dom.getElementById('tecAuthError').textContent,
        'Esta clave pertenece al panel NOC principal (/).'
      );
      assert.equal(getTecnicoSessionState(), null);

      // Login with technician key
      dom.getElementById('tecPinInput').value = 'tec-clave-7';
      await dom.getElementById('tecAuthForm').dispatchEvent({ type: 'submit' });

      const session = getTecnicoSessionState();
      assert.equal(session?.role, 'tecnico');
      assert.equal(session?.token, 'tok-tech-1');
      assert.equal(dom.body.classList.contains('auth-locked'), false);
      assert.equal(dom.getElementById('tecUserName').textContent, 'Carlos Técnico');
      assert.equal(dom.getElementById('tecUserArea').textContent, 'Planta Externa');

      // Verify polling registered at 60000ms and invoke once
      assert.deepEqual(pollIntervals, [60000]);
      await capturedPollFn();

      // Verify EVERY fetch URL strictly adheres to allowed technician prefixes
      for (const call of fetchCalls) {
        const allowed =
          call.url.startsWith('api/auth/') ||
          call.url.startsWith('api/tecnico/derivaciones') ||
          call.url.startsWith('api/push/');
        assert.equal(allowed, true, `Forbidden fetch URL from /tecnicos: ${call.url}`);
      }

      // Verify XSS escaping and integrated Ver mapa button (no external href on card; invalid coords omit button)
      const listHtml = dom.getElementById('tecList').innerHTML;
      assert.equal(listHtml.includes('<script>'), false);
      assert.equal(listHtml.includes('<img src=x'), false);
      assert.equal(listHtml.includes('<svg onload'), false);
      assert.equal(listHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
      assert.equal(
        dom.getElementById('tecList').querySelectorAll('[data-tec-action="open-map"]').length,
        1
      );
      assert.equal(listHtml.includes('javascript:alert(1)'), false);

      // Verify default Pendientes tab, swapped chip order, and search input
      const chips = dom.getElementById('tecChips').querySelectorAll('[data-tec-filter]');
      assert.deepEqual(
        chips.map((c) => c.dataset.tecFilter),
        ['PENDIENTE', '', 'EN_PROCESO', 'RESUELTO']
      );
      assert.equal(chips[0].classList.contains('active'), true);
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000101'), true);
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000102'), false);

      const finalizadosChip = chips.find((c) => c.dataset.tecFilter === 'RESUELTO');
      assert.ok(finalizadosChip);
      await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: finalizadosChip });
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000102'), true);
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000101'), false);

      const allChip = chips.find((c) => c.dataset.tecFilter === '');
      await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: allChip });
      dom.getElementById('tecSearch').value = 'NAP-04';
      await dom.getElementById('tecSearch').dispatchEvent({ type: 'input', target: dom.getElementById('tecSearch') });
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000101'), true);
      assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000102'), false);
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  });

  it('4. confirms receipt with a single button (PATCH /api/tecnico/derivaciones/:id) and locks session on 401', async () => {
    const dom = createPortalDom();
    const win = createWindowMock();
    const validSession = {
      token: 'tok-tech-update',
      userId: 9,
      nombre: 'Luis Campos',
      area: 'Fibra Óptica',
      role: 'tecnico',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    };
    const storage = createMemoryStorage({
      [TECNICO_AUTH_STORAGE_KEY]: JSON.stringify(validSession),
    });

    let currentRecord = {
      id: 55,
      idEvento: 'EV-I-0000055',
      estado: 'PENDIENTE',
      tipoFalla: 'Corte de Fibra',
      fechaDerivacion: '2026-12-15T12:00:00Z',
      olt: 'HUB-CARUPANO',
      tarjeta: '3',
      pon: '4',
      cajaNap: 'NAP-22',
      usuarios: 12,
      coordenadas: '10.67,-63.25',
      remitidoPor: 'Analista NOC',
      observacionDerivacion: 'Empalme roto',
      vistoAt: '2026-12-15 16:01:00',
      recibidoAt: null,
      registroAreaDerivada: null,
      observacionArea: '',
    };

    let patchCalled = false;
    let should401 = false;
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u === 'api/auth/me') {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 9, nombre: 'Luis Campos', rol: 'tecnico', area: 'Fibra Óptica' },
          }),
          { status: 200 }
        );
      }
      if (u.startsWith('api/tecnico/derivaciones/55') && init.method === 'PATCH') {
        if (should401) {
          return new Response(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: 'Expirado' }), {
            status: 401,
          });
        }
        patchCalled = true;
        assert.equal(init.headers?.Authorization, 'Bearer tok-tech-update');
        const payload = JSON.parse(init.body);
        if (payload.finalizado) {
          assert.equal(payload.estado, 'RESUELTO');
          currentRecord = {
            ...currentRecord,
            estado: 'RESUELTO',
            recibidoAt: currentRecord.recibidoAt || '2026-12-15 16:05:00',
            registroAreaDerivada: '2026-12-15 16:12:00',
          };
        } else {
          assert.equal(payload.estado, 'EN_PROCESO');
          assert.equal(payload.recibido, true);
          currentRecord = {
            ...currentRecord,
            estado: 'EN_PROCESO',
            recibidoAt: '2026-12-15 16:05:00',
            registroAreaDerivada: null,
          };
        }
        return new Response(JSON.stringify({ ok: true, data: currentRecord }), { status: 200 });
      }
      if (u.startsWith('api/tecnico/derivaciones')) {
        if (should401) {
          return new Response(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: 'Expirado' }), {
            status: 401,
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            data: [currentRecord],
            stats: {
              total: 1,
              pendiente: currentRecord.estado === 'PENDIENTE' ? 1 : 0,
              enProceso: currentRecord.estado === 'EN_PROCESO' ? 1 : 0,
              resuelto: currentRecord.estado === 'RESUELTO' ? 1 : 0,
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    await bootstrapTecnicos({
      doc: dom,
      win,
      storage,
      localStorageObj: createMemoryStorage(),
      fetchImpl,
      navigatorObj: { userAgent: 'Mozilla/5.0' },
      NotificationApi: null,
    });

    const confirmBtns = dom.getElementById('tecList').querySelectorAll('[data-tec-action="confirm"]');
    assert.equal(confirmBtns.length, 1);
    await dom.getElementById('tecList').dispatchEvent({
      type: 'click',
      target: confirmBtns[0],
    });

    assert.equal(patchCalled, true);
    assert.equal(dom.getElementById('tecToast').classList.contains('show'), true);
    assert.equal(dom.getElementById('tecToast').classList.contains('is-hidden'), false);

    // Move to Recibidos (EN_PROCESO) tab and finalize order
    const recibidosTab = dom
      .getElementById('tecChips')
      .querySelectorAll('[data-tec-filter]')
      .find((c) => c.dataset.tecFilter === 'EN_PROCESO');
    await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: recibidosTab });
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Recibido'), true);
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Visto:'), false, 'Operaciones UI must hide Visto timestamp from technician');

    const finalizeBtns = dom.getElementById('tecList').querySelectorAll('[data-tec-action="finalize"]');
    assert.equal(finalizeBtns.length, 1);
    await dom.getElementById('tecList').dispatchEvent({
      type: 'click',
      target: finalizeBtns[0],
    });

    // Switch to Finalizados (RESUELTO) tab and verify final state
    const finalizadosTab = dom
      .getElementById('tecChips')
      .querySelectorAll('[data-tec-filter]')
      .find((c) => c.dataset.tecFilter === 'RESUELTO');
    await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: finalizadosTab });
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Finalizado · 16:12'), true);
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Visto:'), false);
    assert.equal(dom.getElementById('tecList').querySelectorAll('[data-tec-action="confirm"]').length, 0);
    assert.equal(dom.getElementById('tecList').querySelectorAll('[data-tec-action="finalize"]').length, 0);

    // Simulate 401 on subsequent refresh -> locks portal immediately
    should401 = true;
    await dom.getElementById('btnTecRefresh').dispatchEvent({ type: 'click' });
    assert.equal(getTecnicoSessionState(), null);
    assert.equal(storage.getItem(TECNICO_AUTH_STORAGE_KEY), null);
    assert.equal(dom.body.classList.contains('auth-locked'), true);
    assert.equal(dom.getElementById('tecAuthGate').classList.contains('is-hidden'), false);
  });

  it('5. NOC-parity notifications on new reports, push scoping (NOC_PUSH_SET_SCOPE tecnico), local fallback, and logout unsubscribe', async () => {
    const dom = createPortalDom();
    const win = createWindowMock();
    const storage = createMemoryStorage({
      [TECNICO_AUTH_STORAGE_KEY]: JSON.stringify({
        token: 'tok-push-tech',
        userId: 12,
        nombre: 'María Push',
        area: 'Planta Externa',
        role: 'tecnico',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    });
    const localStorageObj = createMemoryStorage();

    const swPostedMessages = [];
    const shownNotifications = [];
    const swListeners = new Map();
    const fakeSub = makeFakeBrowserSubscription('https://push.example/sub/tech-device-1');
    let currentBrowserSub = null;
    let unsubscribedInBrowser = false;
    fakeSub.unsubscribe = async () => {
      unsubscribedInBrowser = true;
      currentBrowserSub = null;
      return true;
    };

    const swReg = {
      active: {
        postMessage: (msg) => swPostedMessages.push(msg),
      },
      showNotification: async (title, options) => {
        shownNotifications.push({ title, options });
      },
      pushManager: {
        getSubscription: async () => currentBrowserSub,
        subscribe: async () => {
          currentBrowserSub = fakeSub;
          return fakeSub;
        },
      },
    };

    const registeredSwUrls = [];
    const lookedUpScopes = [];
    let appBadgeCount = null;
    const navigatorObj = {
      userAgent: 'Mozilla/5.0',
      setAppBadge: async (count) => {
        appBadgeCount = count;
      },
      clearAppBadge: async () => {
        appBadgeCount = 0;
      },
      serviceWorker: {
        controller: swReg.active,
        register: async (url, opts) => {
          registeredSwUrls.push({ url, scope: opts?.scope });
          return swReg;
        },
        getRegistration: async (scope) => {
          lookedUpScopes.push(scope);
          return swReg;
        },
        ready: Promise.resolve(swReg),
        addEventListener: (type, fn) => {
          if (!swListeners.has(type)) swListeners.set(type, []);
          swListeners.get(type).push(fn);
        },
        removeEventListener: (type, fn) => {
          const arr = swListeners.get(type) || [];
          const i = arr.indexOf(fn);
          if (i >= 0) arr.splice(i, 1);
        },
      },
    };

    const NotificationApi = {
      permission: 'default',
      requestPermission: async () => {
        NotificationApi.permission = 'granted';
        return 'granted';
      },
    };

    let soundPlayCount = 0;
    let derivFetchCount = 0;
    let includeArrivedReport = false;
    const pushRequests = [];
    const baseItem = {
      id: 99,
      correlativo: '0000099',
      idEvento: 'EV-I-0000099',
      estado: 'PENDIENTE',
      tipoFalla: 'Avería Push',
      fechaDerivacion: '2026-12-15 16:00:00',
      olt: 'HUB-CARUPANO',
      tarjeta: '1',
      pon: '1',
      cajaNap: 'NAP-99',
      usuarios: 4,
      coordenadas: '',
      remitidoPor: 'NOC',
      observacionDerivacion: 'Push test',
      vistoAt: '2026-12-15 16:00:05',
      recibidoAt: null,
    };
    const newlyArrivedItem = {
      id: 105,
      correlativo: '0000105',
      idEvento: 'EV-I-0000105',
      estado: 'PENDIENTE',
      tipoFalla: 'Corte Troncal',
      fechaDerivacion: '2026-12-15 16:05:00',
      olt: 'HUB-BLUESKY',
      tarjeta: '2',
      pon: '6',
      cajaNap: 'NAP-105',
      usuarios: 16,
      coordenadas: '10.95,-63.84',
      remitidoPor: 'David Moro',
      observacionDerivacion: 'Verificar fibra urgente',
      vistoAt: null,
      recibidoAt: null,
    };

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u === 'api/auth/me') {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 12, nombre: 'María Push', rol: 'tecnico', area: 'Planta Externa' },
          }),
          { status: 200 }
        );
      }
      if (u === 'api/tecnico/derivaciones/visto') {
        return new Response(
          JSON.stringify({ ok: true, updatedCount: 1, vistoAt: '2026-12-15 16:05:10' }),
          { status: 200 }
        );
      }
      if (u.startsWith('api/tecnico/derivaciones')) {
        derivFetchCount += 1;
        const list = includeArrivedReport ? [newlyArrivedItem, baseItem] : [baseItem];
        return new Response(
          JSON.stringify({
            ok: true,
            data: list,
            stats: { total: list.length, pendiente: list.length, enProceso: 0, resuelto: 0 },
          }),
          { status: 200 }
        );
      }
      if (u === 'api/push/public-key') {
        pushRequests.push({ url: u, method: 'GET' });
        return new Response(JSON.stringify({ configured: true, publicKey: makeFakePushKey() }), {
          status: 200,
        });
      }
      if (u === 'api/push/subscribe') {
        pushRequests.push({
          url: u,
          method: init.method,
          auth: init.headers?.Authorization,
          body: JSON.parse(init.body),
        });
        return new Response(JSON.stringify({ ok: true, role: 'tecnico', userId: 12 }), { status: 201 });
      }
      if (u === 'api/push/unsubscribe') {
        pushRequests.push({
          url: u,
          method: init.method,
          auth: init.headers?.Authorization,
          body: JSON.parse(init.body),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    await bootstrapTecnicos({
      doc: dom,
      win,
      storage,
      localStorageObj,
      fetchImpl,
      navigatorObj,
      NotificationApi,
      playSoundImpl: async () => {
        soundPlayCount += 1;
        return true;
      },
    });

    const initialFetchCount = derivFetchCount;
    assert.equal(soundPlayCount, 0);
    assert.equal(dom.getElementById('tecNotifBadge').classList.contains('is-hidden'), true);

    // Click enable push
    await dom.getElementById('btnTecPush').dispatchEvent({ type: 'click' });

    assert.equal(
      swPostedMessages.some((m) => m.type === 'NOC_PUSH_SET_SCOPE' && m.scope === 'tecnico'),
      true
    );
    const subReq = pushRequests.find((r) => r.url === 'api/push/subscribe');
    assert.ok(subReq);
    assert.equal(subReq.auth, 'Bearer tok-push-tech');
    assert.equal(subReq.body.endpoint, 'https://push.example/sub/tech-device-1');
    assert.equal(dom.getElementById('btnTecPush').getAttribute('aria-pressed'), 'true');

    // Simulate new remitted report detected during refresh/polling -> triggers NOC-parity notifications
    includeArrivedReport = true;
    await dom.getElementById('btnTecRefresh').dispatchEvent({ type: 'click' });
    assert.equal(soundPlayCount, 1);
    assert.equal(dom.getElementById('tecNotifBadge').textContent, '1');
    assert.equal(dom.getElementById('tecNotifBadge').classList.contains('is-hidden'), false);
    assert.equal(dom.title, '(1) Portal Técnicos · NOC Wave');
    assert.equal(appBadgeCount, 1);
    assert.equal(dom.getElementById('tecNotifList').innerHTML.includes('EV-I-0000105'), true);
    assert.equal(shownNotifications.length, 1);
    assert.equal(shownNotifications[0].title, 'Nuevo reporte remitido · EV-I-0000105');
    assert.deepEqual(shownNotifications[0].options.vibrate, [200, 100, 200]);
    assert.equal(shownNotifications[0].options.icon, './icons/icon-192.png');
    assert.equal(shownNotifications[0].options.badge, './icons/badge-96.png');
    assert.equal(shownNotifications[0].options.tag, 'noc-derivacion-105');
    assert.equal(shownNotifications[0].options.renotify, true);

    // Non-derivacion push message must be ignored
    for (const fn of swListeners.get('message') || []) {
      await fn({ data: { type: 'NOC_PUSH_RECEIVED', data: { type: 'noc-order', orderId: 'ORD-1' } } });
      await fn({ data: { type: 'NOC_PUSH_RECEIVED', data: { type: 'adminolt' } } });
      await fn({ data: { type: 'NOC_PUSH_RECEIVED', data: { type: 'smartolt' } } });
    }
    assert.equal(derivFetchCount, initialFetchCount + 1);

    // Derivacion push message plays sound and refreshes derivations
    for (const fn of swListeners.get('message') || []) {
      await fn({ data: { type: 'NOC_PUSH_RECEIVED', data: { type: 'derivacion', derivacionId: 99 } } });
    }
    assert.equal(derivFetchCount, initialFetchCount + 2);
    assert.equal(soundPlayCount, 2);

    // NOC_PUSH_SUBSCRIPTION_CHANGED triggers authenticated re-subscribe
    const prevSubCount = pushRequests.filter((r) => r.url === 'api/push/subscribe').length;
    for (const fn of swListeners.get('message') || []) {
      await fn({ data: { type: 'NOC_PUSH_SUBSCRIPTION_CHANGED' } });
    }
    assert.equal(
      pushRequests.filter((r) => r.url === 'api/push/subscribe').length,
      prevSubCount + 1
    );

    // NOC_PUSH_CLICK highlights targeted derivation card (no modal)
    for (const fn of swListeners.get('message') || []) {
      await fn({ data: { type: 'NOC_PUSH_CLICK', data: { type: 'derivacion', derivacionId: 99 } } });
    }
    assert.equal(dom.getElementById('tecList').innerHTML.includes('tec-card--highlight'), true);

    // Clear notification center clears badge & document title
    await dom.getElementById('btnTecNotifClear').dispatchEvent({ type: 'click' });
    assert.equal(dom.getElementById('tecNotifBadge').classList.contains('is-hidden'), true);
    assert.equal(dom.title, 'Portal Técnicos · NOC Wave');
    assert.equal(appBadgeCount, 0);

    // Logout calls api/push/unsubscribe with Bearer token, clears TECNICO_AUTH_STORAGE_KEY and TEC_PUSH_STORAGE_KEY
    assert.equal(registeredSwUrls[0]?.url, './sw.js');
    assert.equal(registeredSwUrls[0]?.scope, './');
    await dom.getElementById('btnTecLogout').dispatchEvent({ type: 'click' });
    const unsubReq = pushRequests.find((r) => r.url === 'api/push/unsubscribe');
    assert.ok(unsubReq);
    assert.equal(unsubReq.auth, 'Bearer tok-push-tech');
    assert.equal(unsubReq.body.endpoint, 'https://push.example/sub/tech-device-1');
    assert.equal(unsubscribedInBrowser, true);
    assert.equal(storage.getItem(TECNICO_AUTH_STORAGE_KEY), null);
    assert.equal(localStorageObj.getItem(`${STORAGE_KEY}_tec_push_enabled`), null);
    assert.equal(getTecnicoSessionState(), null);
  });

  it('6. handles stale GET vs PATCH race, delayed visto when hidden->visible, local push fallback (XAMPP), and boot 401', async () => {
    const dom = createPortalDom();
    dom.visibilityState = 'hidden';
    const win = createWindowMock();
    const storage = createMemoryStorage({
      [TECNICO_AUTH_STORAGE_KEY]: JSON.stringify({
        token: 'tok-race',
        userId: 15,
        nombre: 'Pedro Race',
        area: 'Empalme',
        role: 'tecnico',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    });

    const staleItem = {
      id: 77,
      idEvento: 'EV-I-0000077',
      estado: 'PENDIENTE',
      tipoFalla: 'Corte',
      fechaDerivacion: '2026-12-15T10:00:00Z',
      olt: 'OLT-1',
      tarjeta: '1',
      pon: '2',
      cajaNap: 'NAP-7',
      usuarios: 10,
      coordenadas: '',
      remitidoPor: 'NOC',
      observacionDerivacion: 'Inicial',
      vistoAt: null,
      recibidoAt: null,
      observacionArea: '',
    };
    const updatedItem = {
      ...staleItem,
      estado: 'EN_PROCESO',
      vistoAt: '2026-12-15 10:02:00',
      recibidoAt: '2026-12-15 10:05:00',
      registroAreaDerivada: null,
    };
    const newUnseenItem = {
      id: 88,
      idEvento: 'EV-I-0000088',
      estado: 'PENDIENTE',
      tipoFalla: 'Atenuación Nueva',
      fechaDerivacion: '2026-12-15T16:30:00Z',
      olt: 'OLT-2',
      tarjeta: '2',
      pon: '5',
      cajaNap: 'NAP-88',
      usuarios: 3,
      coordenadas: '',
      remitidoPor: 'NOC',
      observacionDerivacion: 'Nueva derivación por push',
      vistoAt: null,
      recibidoAt: null,
      observacionArea: '',
    };

    let derivGetCount = 0;
    let vistoCalls = 0;
    let resolveDelayedGet = null;
    let includeUnseen = false;
    const swListeners = new Map();
    const navigatorObj = {
      userAgent: 'Mozilla/5.0',
      serviceWorker: {
        register: async () => ({ active: { postMessage: () => {} } }),
        addEventListener: (type, fn) => {
          if (!swListeners.has(type)) swListeners.set(type, []);
          swListeners.get(type).push(fn);
        },
        removeEventListener: () => {},
      },
    };

    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u === 'api/auth/me') {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 15, nombre: 'Pedro Race', rol: 'tecnico', area: 'Empalme' },
          }),
          { status: 200 }
        );
      }
      if (u === 'api/push/public-key') {
        return new Response(JSON.stringify({ ok: true, configured: false, publicKey: '' }), {
          status: 200,
        });
      }
      if (u === 'api/tecnico/derivaciones/visto') {
        vistoCalls += 1;
        return new Response(
          JSON.stringify({ ok: true, updatedCount: 1, vistoAt: '2026-12-15 10:02:00' }),
          { status: 200 }
        );
      }
      if (u === 'api/tecnico/derivaciones/77' && init.method === 'PATCH') {
        return new Response(JSON.stringify({ ok: true, data: updatedItem }), { status: 200 });
      }
      if (u.startsWith('api/tecnico/derivaciones')) {
        derivGetCount += 1;
        if (derivGetCount === 2) {
          return new Promise((resolve) => {
            resolveDelayedGet = () =>
              resolve(
                new Response(
                  JSON.stringify({
                    ok: true,
                    data: [staleItem],
                    stats: { total: 1, pendiente: 1, enProceso: 0, resuelto: 0 },
                  }),
                  { status: 200 }
                )
              );
          });
        }
        const list = includeUnseen ? [updatedItem, newUnseenItem] : [staleItem];
        return new Response(
          JSON.stringify({
            ok: true,
            data: list,
            stats: { total: list.length, pendiente: 1, enProceso: 0, resuelto: 0 },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const NotificationApiLocal = {
      permission: 'granted',
      requestPermission: async () => 'granted',
    };

    await bootstrapTecnicos({
      doc: dom,
      win,
      storage,
      localStorageObj: createMemoryStorage(),
      fetchImpl,
      navigatorObj,
      NotificationApi: NotificationApiLocal,
    });

    // While hidden, visto must NOT be stamped yet; when tab becomes visible, visto is stamped
    assert.equal(vistoCalls, 0);
    dom.visibilityState = 'visible';
    await dom.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(vistoCalls, 1);

    // Local notification fallback (VAPID unconfigured like XAMPP) activates Push button cleanly
    await dom.getElementById('btnTecPush').dispatchEvent({ type: 'click' });
    assert.equal(dom.getElementById('btnTecPush').getAttribute('aria-pressed'), 'true');

    // Switch to Todos so confirmed item stays in view, start slow GET (#2), then confirm before GET #2 resolves
    const raceAllChip = dom
      .getElementById('tecChips')
      .querySelectorAll('[data-tec-filter]')
      .find((c) => c.dataset.tecFilter === '');
    await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: raceAllChip });
    const slowRefreshPromise = dom.getElementById('btnTecRefresh').dispatchEvent({ type: 'click' });
    const confirmBtns = dom.getElementById('tecList').querySelectorAll('[data-tec-action="confirm"]');
    await dom.getElementById('tecList').dispatchEvent({ type: 'click', target: confirmBtns[0] });

    assert.equal(dom.getElementById('tecList').innerHTML.includes('Marcar finalizada'), true);

    // Resolve stale GET #2 -> must NOT overwrite 'Marcar finalizada' / 'Recibido' with 'Pendiente'
    resolveDelayedGet();
    await slowRefreshPromise;
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Marcar finalizada'), true);
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Confirmar recibido'), false);

    // Part B: NOC_PUSH_CLICK for unseen derivacionId refreshes list, clears search, and highlights card
    includeUnseen = true;
    dom.getElementById('tecSearch').value = 'filtro-viejo';
    await dom.getElementById('tecSearch').dispatchEvent({ type: 'input', target: dom.getElementById('tecSearch') });
    for (const fn of swListeners.get('message') || []) {
      await fn({ data: { type: 'NOC_PUSH_CLICK', data: { type: 'derivacion', derivacionId: 88 } } });
    }
    assert.equal(dom.getElementById('tecSearch').value, '');
    assert.equal(dom.getElementById('tecList').innerHTML.includes('EV-I-0000088'), true);
    assert.equal(dom.getElementById('tecList').innerHTML.includes('tec-card--highlight'), true);

    // Part C: 401 on boot loadDerivaciones must lock portal and NOT start polling
    resetTecnicoPortalState();
    const domBoot401 = createPortalDom();
    const storageBoot401 = createMemoryStorage({
      [TECNICO_AUTH_STORAGE_KEY]: JSON.stringify({
        token: 'tok-expired',
        userId: 20,
        nombre: 'Expired',
        area: 'NOC',
        role: 'tecnico',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    });
    let pollCalls = 0;
    const origSetInterval = globalThis.setInterval;
    globalThis.setInterval = () => {
      pollCalls += 1;
      return { unref() {} };
    };
    try {
      await bootstrapTecnicos({
        doc: domBoot401,
        win: createWindowMock(),
        storage: storageBoot401,
        localStorageObj: createMemoryStorage(),
        fetchImpl: async (url) => {
          if (String(url) === 'api/auth/me') {
            return new Response(JSON.stringify({ ok: false, code: 'UNAUTHORIZED' }), { status: 401 });
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
        navigatorObj: { userAgent: 'Mozilla/5.0' },
        NotificationApi: null,
      });
      assert.equal(getTecnicoSessionState(), null);
      assert.equal(pollCalls, 0);
    } finally {
      globalThis.setInterval = origSetInterval;
    }
  });

  it('7. hides Visto in Operaciones UI, saves comments without changing estado, and renders Leaflet OSM zone map + unmapped list', async () => {
    const multiPts = extractCoordinatesList(
      '10.9852, -63.8647 y 10.9859, -63.8633 | bad 99.5,-63.8 | javascript:alert(1)'
    );
    assert.equal(multiPts.length, 2);
    assert.equal(multiPts[0].lat, 10.9852);
    assert.equal(multiPts[1].lng, -63.8633);

    const dom = createPortalDom();
    const win = createWindowMock();
    const storage = createMemoryStorage({
      [TECNICO_AUTH_STORAGE_KEY]: JSON.stringify({
        token: 'tok-map-comment',
        userId: 33,
        nombre: 'Sofía Campo',
        area: 'Fibra Óptica',
        role: 'tecnico',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    });

    const mappedItem = {
      id: 301,
      idEvento: 'EV-I-0000301',
      estado: 'PENDIENTE',
      tipoFalla: 'Corte Troncal <script>alert(1)</script>',
      fechaDerivacion: '2026-12-15 10:00:00',
      olt: 'H1-PORLAMAR',
      tarjeta: '14',
      pon: '13',
      cajaNap: 'H1T14P13N4',
      usuarios: 18,
      coordenadas: '10.9852, -63.8647 y 10.9859, -63.8633',
      remitidoPor: 'NOC',
      observacionDerivacion: 'Verificar empalme',
      vistoAt: '2026-12-15 10:01:00',
      recibidoAt: null,
      observacionArea: '',
    };
    const unmappedItem = {
      id: 302,
      idEvento: 'EV-I-0000302',
      estado: 'RESUELTO',
      tipoFalla: 'Atenuación NAP',
      fechaDerivacion: '2026-12-15 09:00:00',
      olt: 'H2-LA-MIRA',
      tarjeta: '5',
      pon: '2',
      cajaNap: 'NAP-SIN-GPS',
      usuarios: 4,
      coordenadas: 'Sin coordenadas',
      remitidoPor: 'NOC',
      observacionDerivacion: 'Sin GPS',
      vistoAt: '2026-12-15 09:05:00',
      recibidoAt: '2026-12-15 09:30:00',
      observacionArea: 'Normalizado',
    };

    let currentItems = [mappedItem, unmappedItem];
    const patchCalls = [];
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      if (u === 'api/auth/me') {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 33, nombre: 'Sofía Campo', rol: 'tecnico', area: 'Fibra Óptica' },
          }),
          { status: 200 }
        );
      }
      if (u === 'api/tecnico/derivaciones/visto') {
        return new Response(JSON.stringify({ ok: true, updatedCount: 0, vistoAt: '2026-12-15 10:01:00' }), {
          status: 200,
        });
      }
      if (u === 'api/tecnico/derivaciones/301' && init.method === 'PATCH') {
        const body = JSON.parse(init.body);
        patchCalls.push(body);
        currentItems = [
          { ...mappedItem, observacionArea: body.observacionArea },
          unmappedItem,
        ];
        return new Response(JSON.stringify({ ok: true, data: currentItems[0] }), { status: 200 });
      }
      if (u.startsWith('api/tecnico/derivaciones')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: currentItems,
            stats: { total: 2, pendiente: 1, enProceso: 0, resuelto: 1 },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const mapTileUrls = [];
    const mapCircles = [];
    const mapMarkers = [];
    let fitBoundsCalls = 0;
    let popupOpenedCount = 0;
    const mockLeaflet = {
      map() {
        return {
          setView() { return this; },
          invalidateSize() {},
          fitBounds() { fitBoundsCalls += 1; },
          remove() {},
        };
      },
      tileLayer(url) {
        mapTileUrls.push(url);
        return { addTo() { return this; } };
      },
      layerGroup() {
        return {
          clearLayers() {},
          addTo() { return this; },
        };
      },
      circle(coords, opts) {
        const rec = { coords, opts, popup: '' };
        mapCircles.push(rec);
        return {
          bindPopup(html) { rec.popup = html; return this; },
          openPopup() { popupOpenedCount += 1; },
          on() { return this; },
          addTo() { return this; },
        };
      },
      circleMarker(coords, opts) {
        const rec = { coords, opts, popup: '' };
        mapMarkers.push(rec);
        return {
          bindPopup(html) { rec.popup = html; return this; },
          openPopup() { popupOpenedCount += 1; },
          on() { return this; },
          addTo() { return this; },
        };
      },
    };

    await bootstrapTecnicos({
      doc: dom,
      win,
      storage,
      localStorageObj: createMemoryStorage(),
      fetchImpl,
      navigatorObj: { userAgent: 'Mozilla/5.0' },
      NotificationApi: null,
      leafletApi: mockLeaflet,
    });

    // Visto timestamp MUST NEVER appear in Operaciones UI
    assert.equal(dom.getElementById('tecList').innerHTML.includes('Visto:'), false);

    // Default Pendientes tab shows mappedItem (PENDIENTE); comment button saves without changing estado
    const commentBtns = dom.getElementById('tecList').querySelectorAll('[data-tec-action="comment"]');
    assert.equal(commentBtns.length, 1);
    await dom.getElementById('tecList').dispatchEvent({ type: 'click', target: commentBtns[0] });
    assert.equal(dom.getElementById('tecCommentModal').classList.contains('is-hidden'), false);
    dom.getElementById('tcObs').value = 'Empalme húmedo, se procede a secar';
    await dom.getElementById('btnTecSaveComment').dispatchEvent({ type: 'click' });

    assert.equal(patchCalls.length, 1);
    assert.deepEqual(patchCalls[0], { observacionArea: 'Empalme húmedo, se procede a secar' });
    assert.equal(dom.getElementById('tecCommentModal').classList.contains('is-hidden'), true);
    assert.equal(
      dom.getElementById('tecList').innerHTML.includes('Empalme húmedo, se procede a secar'),
      true
    );

    // Click "Ver mapa" directly on incident card -> opens integrated Leaflet map focused on that incident
    const openMapBtn = dom.getElementById('tecList').querySelectorAll('[data-tec-action="open-map"]')[0];
    assert.ok(openMapBtn);
    await dom.getElementById('tecList').dispatchEvent({ type: 'click', target: openMapBtn });
    assert.equal(dom.getElementById('tecList').classList.contains('is-hidden'), true);
    assert.equal(dom.getElementById('tecMapSection').classList.contains('is-hidden'), false);
    assert.equal(mapTileUrls[0], 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png');
    assert.equal(mapCircles.length, 1);
    assert.equal(mapMarkers.length, 2);
    assert.equal(fitBoundsCalls, 1);
    assert.equal(popupOpenedCount, 1);
    assert.equal(mapMarkers[0].popup.includes('<script>'), false);
    assert.equal(mapMarkers[0].popup.includes('Empalme húmedo, se procede a secar'), true);
    assert.equal(mapMarkers[0].popup.includes('Visto:'), false);
    assert.equal(mapMarkers[0].popup.includes('tec-btn-gmaps'), true);
    assert.equal(mapMarkers[0].popup.includes('https://www.google.com/maps?q=10.9852%2C-63.8647'), true);

    // Click "Centrar incidencia" -> re-centers and opens popup on the incident that opened the map
    await dom.getElementById('btnTecMapFit').dispatchEvent({ type: 'click' });
    assert.equal(fitBoundsCalls, 2);
    assert.equal(popupOpenedCount, 2);

    // Switch filter to Todos while in map view -> shows mapped count and unmapped RESUELTO item
    const allChip7 = dom
      .getElementById('tecChips')
      .querySelectorAll('[data-tec-filter]')
      .find((c) => c.dataset.tecFilter === '');
    await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: allChip7 });
    assert.equal(dom.getElementById('tecMapCount').textContent, '1');
    assert.equal(dom.getElementById('tecMapUnmapped').classList.contains('is-hidden'), false);
    assert.equal(dom.getElementById('tecMapUnmapped').innerHTML.includes('EV-I-0000302'), true);
  });

  it('8. displays extended order info, comment time, recibidoPorNombre, and opens #tecDetailModal ticket card', async () => {
    const dom = createPortalDom();
    const win = createWindowMock(dom);
    const storage = createMemoryStorage();
    const copiedTexts = [];

    const item = {
      id: 401,
      registroId: 901,
      correlativo: '0000401',
      idEvento: 'EV-F-0000401',
      registroEstado: 'FINALIZACION',
      analistaNombre: 'David Moro',
      tipoFalla: 'Avería de Red',
      olt: 'HUB-CARUPANO',
      tarjeta: '2',
      pon: '4',
      cajaNap: 'NAP-401',
      coordenadas: '10.67, -63.25',
      usuarios: 18,
      ticket: 'TK-401',
      fechaInicio: '2026-12-18',
      horaInicio: '10:00',
      fechaAccion: '2026-12-18',
      horaAccion: '10:30',
      fechaActualizacion: '2026-12-18 10:30:00',
      tiempoAfectacion: '30 min',
      acciones: 'Revisión remota de puertos PON',
      observacion: 'Caída total de NAP',
      observacionDerivacion: 'Verificar empalme troncal',
      fechaDerivacion: '2026-12-18 10:30:00',
      areaDerivada: 'Planta Externa',
      tecnicoNombre: 'Carlos Fibra',
      remitidoPor: 'David Moro',
      estado: 'EN_PROCESO',
      vistoAt: '2026-12-18 10:32:00',
      recibidoAt: '2026-12-18 10:35:00',
      recibidoPorNombre: 'Luis Campo',
      observacionArea: 'En camino con fusionadora',
      comentarioAt: '2026-12-18 10:42:00',
      comentarioPorNombre: 'Luis Campo',
      registroAreaDerivada: '2026-12-18 10:42:00',
    };

    const sessionPayload = {
      token: 'tec-token-8',
      userId: 5,
      nombre: 'Luis Campo',
      area: 'Planta Externa',
      role: 'tecnico',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    };
    storage.setItem(TECNICO_AUTH_STORAGE_KEY, JSON.stringify(sessionPayload));

    const fetchImpl = async (url) => {
      const u = String(url);
      if (u.includes('/auth/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 5, nombre: 'Luis Campo', rol: 'tecnico', area: 'Planta Externa' },
          }),
          { status: 200 }
        );
      }
      if (u.includes('/tecnico/derivaciones/visto')) {
        return new Response(
          JSON.stringify({ ok: true, updatedCount: 0, vistoAt: null }),
          { status: 200 }
        );
      }
      if (u.includes('/tecnico/derivaciones')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: [item],
            stats: { total: 1, pendiente: 0, enProceso: 1, resuelto: 0 },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    await bootstrapTecnicos({
      doc: dom,
      win,
      storage,
      localStorageObj: createMemoryStorage(),
      fetchImpl,
      navigatorObj: {
        userAgent: 'Mozilla/5.0',
        clipboard: {
          writeText: async (text) => {
            copiedTexts.push(text);
          },
        },
      },
      NotificationApi: null,
    });

    // Switch to Todos to view EN_PROCESO card
    const allChip = dom
      .getElementById('tecChips')
      .querySelectorAll('[data-tec-filter]')
      .find((c) => c.dataset.tecFilter === '');
    await dom.getElementById('tecChips').dispatchEvent({ type: 'click', target: allChip });

    const listHtml = dom.getElementById('tecList').innerHTML;
    assert.equal(listHtml.includes('TK-401'), true);
    assert.equal(listHtml.includes('Por: Luis Campo'), true);
    assert.equal(listHtml.includes('Revisión remota de puertos PON'), true);
    assert.equal(listHtml.includes('Caída total de NAP'), true);
    assert.equal(listHtml.includes('Comentario ('), true);

    // Click "Ver tarjeta" -> opens #tecDetailModal with ticket card text
    const detailBtn = dom.getElementById('tecList').querySelectorAll('[data-tec-action="detail"]')[0];
    assert.ok(detailBtn);
    await dom.getElementById('tecList').dispatchEvent({ type: 'click', target: detailBtn });
    assert.equal(dom.getElementById('tecDetailModal').classList.contains('is-hidden'), false);
    assert.match(dom.getElementById('tdTitle').textContent, /EV-F-0000401/);
    assert.match(dom.getElementById('tdMeta').innerHTML, /Luis Campo/);
    assert.match(dom.getElementById('tdHistory').innerHTML, /En camino con fusionadora/);
    assert.match(dom.getElementById('tdTicketPrev').textContent, /\*TICKET:\* TK-401/);
    assert.match(dom.getElementById('tdTicketPrev').textContent, /\*CAJA NAP:\* NAP-401/);

    await dom.getElementById('btnTecCopyTicket').dispatchEvent({ type: 'click' });
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0], /EV-F-0000401/);

    await dom.getElementById('btnCloseTecDetailFooter').dispatchEvent({ type: 'click' });
    assert.equal(dom.getElementById('tecDetailModal').classList.contains('is-hidden'), true);
  });
});
