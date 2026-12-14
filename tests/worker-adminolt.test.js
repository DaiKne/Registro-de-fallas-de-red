import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../worker/errors.js';
import { MONITORED_HUB_ONUS } from '../js/domain/adminOlt.js';
import {
  createAdminOltClient,
  getAdminOltClient,
  resetAdminOltClients,
} from '../worker/adminOltClient.js';

function makeHeaders({
  setCookies = [],
  contentType = 'application/json; charset=utf-8',
  location = null,
  omitGetSetCookie = false,
} = {}) {
  const headers = {
    get(name) {
      const lower = String(name).toLowerCase();
      if (lower === 'content-type') return contentType;
      if (lower === 'set-cookie') return setCookies.length > 0 ? setCookies.join(', ') : null;
      if (lower === 'location') return location;
      return null;
    },
  };
  if (!omitGetSetCookie) {
    headers.getSetCookie = () => [...setCookies];
  }
  return headers;
}

function jsonResponse(
  payload,
  { status = 200, setCookies = [], contentType = 'application/json; charset=utf-8', omitGetSetCookie = false } = {}
) {
  const bodyText = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ setCookies, contentType, omitGetSetCookie }),
    text: async () => bodyText,
    json: async () => payload,
  };
}

function htmlResponse(html, { status = 200, setCookies = [], location = null, omitGetSetCookie = false } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ setCookies, contentType: 'text/html; charset=utf-8', location, omitGetSetCookie }),
    text: async () => html,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  };
}

function redirectResponse(location, { status = 302, setCookies = [], omitGetSetCookie = false } = {}) {
  return {
    ok: false,
    status,
    headers: makeHeaders({ setCookies, contentType: 'text/html; charset=utf-8', location, omitGetSetCookie }),
    text: async () => '',
  };
}

function createFakeWebSocketClass({ onOpen, autoOpenDelayMs = 1 } = {}) {
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0; // CONNECTING
      this.closed = false;
      this.closeCalls = 0;
      this.listeners = new Map();
      sockets.push(this);

      if (autoOpenDelayMs >= 0) {
        setTimeout(() => {
          if (this.closed) return;
          this.readyState = 1; // OPEN
          this.emit('open', {});
          if (onOpen) onOpen(this);
        }, autoOpenDelayMs);
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    emit(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) {
        fn(event);
      }
    }

    sendMessage(payload) {
      if (this.closed) return;
      this.emit('message', {
        data: typeof payload === 'string' ? payload : JSON.stringify(payload),
      });
    }

    close(code = 1000, reason = '') {
      this.closeCalls += 1;
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3; // CLOSED
      this.emit('close', { code, reason });
    }
  }

  return {
    sockets,
    factory: (url) => new FakeWebSocket(url),
  };
}

function defaultCatalog() {
  return [
    {
      id: 101,
      name: 'OLT-CARUPANO',
      total_onus: 540,
      state: '<div class="spinner-border"></div>',
      uptime: '<div class="spinner-border"></div>',
      username: 'olt-secret-user',
      password: 'olt-secret-password',
      host: '10.0.0.10',
      ssh_port: 2222,
      olt: '<a href="/olt/101">OLT-CARUPANO</a>',
      actions: '<button>Edit</button>',
    },
    {
      id: 102,
      name: 'OLT-ATAMO',
      total_onus: 320,
      state: '<div class="spinner-border"></div>',
      uptime: '<div class="spinner-border"></div>',
      username: 'olt-secret-user-2',
      password: 'olt-secret-password-2',
      host: '10.0.0.11',
      ssh_port: 22,
    },
    {
      id: 901,
      name: 'OLT1-R1-CGNAT1-CRPN',
      total_onus: 10,
    },
    {
      id: 902,
      name: 'OLT2-R1-CGNAT1-CRPN',
      total_onus: 20,
    },
    {
      id: 903,
      name: 'OLT2-Z2-ATAMO',
      total_onus: 30,
    },
    {
      id: 904,
      name: 'OLT1-R2-CGNAT1-CRPN',
      total_onus: 40,
    },
  ];
}

function defaultHubRowsBySearch() {
  return {
    '4861-Kelvin-Rodriguez-HUB-Tortu': [
      {
        id: 4861,
        name: '4861-Kelvin-Rodriguez-HUB-Tortu-EXTRA',
        olt__name: 'OLT-WRONG',
        status: 'Offline',
      },
      {
        id: 4861,
        name: '4861-Kelvin-Rodriguez-HUB-Tortu',
        olt__name: 'OLT-CARUPANO',
        status: 'Online',
        phone: '+58-000-0000001',
        address: 'Calle Demo 1',
        latitude: '10.1',
        longitude: '-63.1',
        sn: 'HWTC00000001',
        wan_ip_onu: '10.20.30.40',
        comment: 'No debe filtrarse',
      },
    ],
    '17938-WAVE-HUB-BDR': [
      {
        id: 17938,
        name: '17938-WAVE-HUB-BDR',
        olt__name: 'OLT-ATAMO',
        status: 'Power fail',
        phone: '+58-000-0000002',
        address: 'Calle Demo 2',
        sn: 'HWTC00000002',
        comment: 'Comentario privado',
      },
    ],
    '17992-HUB-BDPZ': [
      {
        id: 17992,
        name: '17992-HUB-BDPZ',
        olt__name: 'OLT-ATAMO',
        status: 'LOS',
      },
    ],
    '17993-BDPZ-CORPOELEC': [
      {
        id: 17993,
        name: '17993-BDPZ-CORPOELEC',
        olt__name: 'OLT-CARUPANO',
        status: 'Online',
      },
    ],
  };
}

function createAdminOltMock({
  catalog = defaultCatalog(),
  hubRowsBySearch = defaultHubRowsBySearch(),
  cachedOnRefresh = [],
  wsMessages = [
    {
      message: {
        olt_id: 101,
        status: 'Online',
        online: true,
        temperature: '40C',
        uptime: '12d 4h',
        uptime_full: '12 days, 4 hours, 10 minutes',
        updated_at: '2026-12-12 16:00:00',
        uptime_seconds: 1051800,
      },
    },
    {
      message: {
        olt_id: 102,
        status: 'Offline',
        online: false,
        uptime: '',
        uptime_full: '',
        updated_at: '2026-12-12 16:00:05',
        uptime_seconds: 0,
      },
    },
  ],
  onLoginGet,
  onLoginPost,
  onValidation,
  onOltList,
  onOltRefresh,
  onOnuSearch,
  onKeepAlive,
  omitGetSetCookie = false,
  autoOpenDelayMs = 1,
} = {}) {
  const calls = [];
  let activeCalls = 0;
  let maxConcurrent = 0;
  let loginSeq = 0;
  let sessionValid = false;
  let currentSessionId = '';
  let currentCsrf = '';

  const wsMock = createFakeWebSocketClass({ autoOpenDelayMs });

  const fetchImpl = async (url, opts = {}) => {
    activeCalls += 1;
    if (activeCalls > maxConcurrent) maxConcurrent = activeCalls;

    try {
      const parsedUrl = new URL(url);
      const path = parsedUrl.pathname;
      const method = String(opts.method || 'GET').toUpperCase();
      const headers = opts.headers || {};
      const cookieHeader = String(headers.Cookie || headers.cookie || '');
      const bodyStr = typeof opts.body === 'string' ? opts.body : String(opts.body || '');
      const form = new URLSearchParams(bodyStr);

      calls.push({
        url: String(url),
        path,
        search: parsedUrl.search,
        method,
        redirect: opts.redirect,
        signal: opts.signal,
        headers,
        cookieHeader,
        form,
      });

      if (method === 'GET' && path === '/accounts/login/') {
        if (onLoginGet) {
          const custom = await onLoginGet({ calls });
          if (custom) return custom;
        }
        loginSeq += 1;
        currentCsrf = `csrf-cookie-${loginSeq}`;
        return htmlResponse(
          `<html><form><input type="hidden" name="csrfmiddlewaretoken" value="csrf-form-${loginSeq}"></form></html>`,
          {
            setCookies: [`csrftoken=${currentCsrf}; Path=/; SameSite=Lax`],
            omitGetSetCookie,
          }
        );
      }

      if (method === 'POST' && path === '/accounts/login/') {
        if (onLoginPost) {
          const custom = await onLoginPost({ form, headers, cookieHeader, calls });
          if (custom) return custom;
        }
        sessionValid = true;
        currentSessionId = `sess-${loginSeq}`;
        return redirectResponse('/profile/validation-permission/', {
          setCookies: [
            `sessionid=${currentSessionId}; Path=/; HttpOnly; SameSite=Lax`,
            `csrftoken=${currentCsrf}-auth; Path=/; SameSite=Lax`,
          ],
          omitGetSetCookie,
        });
      }

      if (method === 'GET' && path === '/profile/validation-permission/') {
        if (onValidation) {
          const custom = await onValidation({ headers, cookieHeader, calls });
          if (custom) return custom;
        }
        return redirectResponse('/panel/', { omitGetSetCookie });
      }

      if (!sessionValid || !cookieHeader.includes(`sessionid=${currentSessionId}`)) {
        // Default Django behavior on expired session
        if (path === '/olt/list/json/' || path === '/api/onu/get-onu-dashboard-stats/' || path === '/olt/list-v2/refresh/' || path === '/onu/list/authorized-columns-v2/') {
          return redirectResponse('/accounts/login/?next=' + encodeURIComponent(path), { omitGetSetCookie });
        }
      }

      if (method === 'GET' && path === '/olt/list/json/') {
        if (onOltList) {
          const custom = await onOltList({ headers, cookieHeader, calls });
          if (custom) return custom;
        }
        return jsonResponse(catalog, {
          contentType: 'applications/json',
          omitGetSetCookie,
        });
      }

      if (method === 'GET' && path === '/olt/list-v2/refresh/') {
        if (onOltRefresh) {
          const custom = await onOltRefresh({
            parsedUrl,
            headers,
            cookieHeader,
            signal: opts.signal,
            sockets: wsMock.sockets,
            calls,
          });
          if (custom) return custom;
        }
        const room = parsedUrl.searchParams.get('room');
        const targetWs =
          (room
            ? [...wsMock.sockets].reverse().find((s) => s.url.includes(`/ws/channel/${room}/`))
            : null) || wsMock.sockets[wsMock.sockets.length - 1];
        setTimeout(() => {
          if (!targetWs || targetWs.closed) return;
          for (const msg of wsMessages) {
            targetWs.sendMessage(msg);
          }
        }, 2);
        return jsonResponse({ ok: true, cached: cachedOnRefresh }, { omitGetSetCookie });
      }

      if (method === 'POST' && path === '/onu/list/authorized-columns-v2/') {
        const searchValue = form.get('search[value]') || '';
        if (onOnuSearch) {
          const custom = await onOnuSearch({ searchValue, form, headers, cookieHeader, calls });
          if (custom) return custom;
        }
        const rows = hubRowsBySearch[searchValue] || [];
        return jsonResponse(
          {
            draw: Number(form.get('draw') || 1),
            recordsTotal: rows.length,
            recordsFiltered: rows.length,
            data: rows,
          },
          { omitGetSetCookie }
        );
      }

      if (method === 'GET' && path === '/api/onu/get-onu-dashboard-stats/') {
        if (onKeepAlive) {
          const custom = await onKeepAlive({ headers, cookieHeader, calls });
          if (custom) return custom;
        }
        return jsonResponse({ total: 860, online: 840 }, { omitGetSetCookie });
      }

      throw new Error(`Unexpected request: ${method} ${path}`);
    } finally {
      activeCalls -= 1;
    }
  };

  return {
    fetchImpl,
    webSocketFactory: wsMock.factory,
    sockets: wsMock.sockets,
    calls,
    getMaxConcurrent: () => maxConcurrent,
    invalidateSession: () => {
      sessionValid = false;
    },
  };
}

afterEach(() => {
  resetAdminOltClients();
});

describe('AdminOLT client - group 1: missing credentials', () => {
  it('throws 503 ADMINOLT_NOT_CONFIGURED before calling fetchImpl or WebSocket when user or password is missing', async () => {
    let fetchCalled = false;
    let wsCalled = false;
    const clientNoPass = createAdminOltClient({
      user: 'demo-user',
      password: '',
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('should not fetch');
      },
      webSocketFactory: () => {
        wsCalled = true;
        throw new Error('should not open ws');
      },
    });

    await assert.rejects(
      () => clientNoPass.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 503 && err.code === 'ADMINOLT_NOT_CONFIGURED'
    );
    await assert.rejects(
      () => clientNoPass.keepAlive(),
      (err) => err instanceof HttpError && err.status === 503 && err.code === 'ADMINOLT_NOT_CONFIGURED'
    );
    assert.equal(fetchCalled, false);
    assert.equal(wsCalled, false);

    const clientFromEnv = getAdminOltClient({ ADMINOLT_BASE_URL: 'https://wave.adminolt.com', ADMINOLT_USER: '', ADMINOLT_PASSWORD: '' });
    await assert.rejects(
      () => clientFromEnv.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 503 && err.code === 'ADMINOLT_NOT_CONFIGURED'
    );
  });
});

describe('AdminOLT client - group 2: full flow, cookie handling, WS early close, and stripping', () => {
  it('authenticates, handles applications/json, absorbs cached & WS messages, closes WS immediately without waiting for excluded OLTs, and strips credentials/PII', async () => {
    let wsSendCount = 0;
    const mock = createAdminOltMock({
      omitGetSetCookie: true, // also verifies fallback headers.get('set-cookie')
      cachedOnRefresh: [
        { olt_id: 101, online: true, uptime: '10d 1h', uptime_full: '10 days, 1 hour', updated_at: '2026-12-12 16:00:00' },
        { olt_id: 901, online: false, updated_at: '2026-12-12 16:00:00' }, // excluded OLT in cached must be ignored
      ],
      wsMessages: [
        // Only OLT 102 arrives via WS (OLT 101 came from cached); excluded OLTs 901..904 never arrive!
        {
          message: {
            olt_id: 102,
            status: 'Online',
            online: true,
            temperature: '38C',
            uptime: '5d 2h',
            uptime_full: '5 days, 2 hours, 5 minutes',
            updated_at: '2026-12-12 16:01:00',
            uptime_seconds: 439500,
          },
        },
      ],
      onOltRefresh: async ({ parsedUrl, headers, sockets }) => {
        assert.equal(parsedUrl.searchParams.get('use_cache'), '0');
        assert.match(parsedUrl.searchParams.get('room') || '', /^olt-list-uuid-1$/);
        assert.equal(headers.Referer, 'https://wave.adminolt.com/olt/list/');
        assert.equal(headers['X-Requested-With'], 'XMLHttpRequest');
        const ws = sockets[sockets.length - 1];
        setTimeout(() => {
          if (!ws.closed) {
            wsSendCount += 1;
            ws.sendMessage({
              message: {
                olt_id: 102,
                status: 'Online',
                online: true,
                uptime: '5d 2h',
                uptime_full: '5 days, 2 hours, 5 minutes',
                updated_at: '2026-12-12 16:01:00',
              },
            });
          }
        }, 2);
        return jsonResponse(
          {
            ok: true,
            cached: [
              { olt_id: 101, online: true, uptime: '10d 1h', uptime_full: '10 days, 1 hour', updated_at: '2026-12-12 16:00:00' },
              { olt_id: 901, online: false, updated_at: '2026-12-12 16:00:00' },
            ],
          },
          { omitGetSetCookie: true }
        );
      },
    });

    const loggedLines = [];
    const origLog = console.log;
    console.log = (...args) => loggedLines.push(args.join(' '));
    let snapshot;
    try {
      const client = createAdminOltClient({
        user: 'demo-noc-user',
        password: 'demo-secret-password',
        fetchImpl: mock.fetchImpl,
        webSocketFactory: mock.webSocketFactory,
        uuidFactory: () => 'uuid-1',
        now: () => Date.parse('2026-12-12T16:02:00.000Z'),
        wsTimeoutMs: 5000, // Long timeout proves we did NOT wait on excluded OLTs 901..904
      });

      snapshot = await client.fetchMonitorSnapshot();
    } finally {
      console.log = origLog;
    }

    assert.equal(wsSendCount, 1);
    assert.equal(mock.sockets.length, 1);
    assert.equal(mock.sockets[0].url, 'wss://wave.adminolt.com/ws/channel/olt-list-uuid-1/');
    assert.equal(mock.sockets[0].closed, true);
    assert.equal(mock.calls.every((c) => c.redirect === 'manual'), true);

    // Login assertions
    const loginPost = mock.calls.find((c) => c.method === 'POST' && c.path === '/accounts/login/');
    assert.ok(loginPost);
    assert.equal(loginPost.form.get('csrfmiddlewaretoken'), 'csrf-form-1');
    assert.equal(loginPost.form.get('login'), 'demo-noc-user');
    assert.equal(loginPost.form.get('password'), 'demo-secret-password');
    assert.equal(loginPost.form.get('remember'), 'on');
    assert.equal(loginPost.headers.Referer, 'https://wave.adminolt.com/accounts/login/');
    assert.equal(loginPost.headers.Origin, 'https://wave.adminolt.com');

    // HUB ONU query assertions
    const onuCalls = mock.calls.filter((c) => c.path === '/onu/list/authorized-columns-v2/');
    assert.equal(onuCalls.length, MONITORED_HUB_ONUS.length);
    for (const c of onuCalls) {
      assert.equal(c.headers['X-CSRFToken'], 'csrf-cookie-1-auth');
      assert.equal(c.headers.Referer, 'https://wave.adminolt.com/onu/list/authorized/');
      assert.equal(c.headers['X-Requested-With'], 'XMLHttpRequest');
      assert.equal(c.form.get('draw'), '1');
      assert.equal(c.form.get('start'), '0');
      assert.equal(c.form.get('length'), '10');
      assert.equal(c.form.get('search[regex]'), 'false');
    }

    assert.equal(snapshot.excludedCount, 4);
    assert.equal(snapshot.fromCache, false);
    assert.equal(snapshot.fetchedAt, '2026-12-12T16:02:00.000Z');
    assert.deepEqual(
      snapshot.olts.map((o) => ({ id: o.id, name: o.name, statusCode: o.statusCode, totalOnus: o.totalOnus })),
      [
        { id: 102, name: 'OLT-ATAMO', statusCode: 'online', totalOnus: 320 },
        { id: 101, name: 'OLT-CARUPANO', statusCode: 'online', totalOnus: 540 },
      ]
    );

    for (const olt of snapshot.olts) {
      for (const forbidden of ['username', 'password', 'host', 'ssh_port', 'olt', 'actions']) {
        assert.equal(Object.hasOwn(olt, forbidden), false);
      }
    }

    assert.equal(snapshot.hubOnus.length, 4);
    assert.deepEqual(snapshot.hubOnus[0], {
      key: 'hub-isleta',
      stateKey: 'onu:hub-isleta',
      sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
      displayName: 'HUB - Isleta',
      onuId: 4861,
      oltName: 'OLT-CARUPANO',
      statusCode: 'online',
      statusLabel: 'Online',
      statusRaw: 'Online',
    });
    assert.equal(snapshot.hubOnus[1].statusLabel, 'Power fail');
    for (const hub of snapshot.hubOnus) {
      for (const pii of ['phone', 'address', 'latitude', 'longitude', 'sn', 'wan_ip_onu', 'comment']) {
        assert.equal(Object.hasOwn(hub, pii), false);
      }
    }

    // Logs must never leak credentials, cookies, csrf, or PII
    const allLogs = loggedLines.join('\n');
    assert.equal(allLogs.includes('demo-secret-password'), false);
    assert.equal(allLogs.includes('sess-1'), false);
    assert.equal(allLogs.includes('csrf-cookie'), false);
    assert.equal(allLogs.includes('No debe filtrarse'), false);
  });

  it('removes cookies when Set-Cookie has empty value or Max-Age=0', async () => {
    const mock = createAdminOltMock({
      onLoginGet: async () =>
        htmlResponse(
          '<html><form><input type="hidden" name="csrfmiddlewaretoken" value="csrf-form-1"></form></html>',
          {
            setCookies: [
              'csrftoken=csrf-cookie-1; Path=/',
              'temp_cookie=1; Path=/',
              'empty_cookie=1; Path=/',
            ],
          }
        ),
      onValidation: async () =>
        htmlResponse('<html>ok</html>', {
          setCookies: ['temp_cookie=gone; Max-Age=0; Path=/', 'empty_cookie=; Path=/'],
        }),
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-cookie',
    });

    await client.fetchMonitorSnapshot();
    const loginPostCall = mock.calls.find((c) => c.method === 'POST' && c.path === '/accounts/login/');
    assert.ok(loginPostCall);
    assert.equal(loginPostCall.cookieHeader.includes('temp_cookie=1'), true);
    assert.equal(loginPostCall.cookieHeader.includes('empty_cookie=1'), true);

    const oltJsonCall = mock.calls.find((c) => c.path === '/olt/list/json/');
    assert.ok(oltJsonCall);
    assert.equal(oltJsonCall.cookieHeader.includes('temp_cookie='), false);
    assert.equal(oltJsonCall.cookieHeader.includes('empty_cookie='), false);
    assert.match(oltJsonCall.cookieHeader, /sessionid=sess-\d+/);
  });
});

describe('AdminOLT client - group 3: partial vs total WebSocket timeout', () => {
  it('marks only missing monitored OLT as Offline (sin respuesta) when partial WS messages arrive', async () => {
    const mock = createAdminOltMock({
      wsMessages: [
        {
          message: {
            olt_id: 101,
            status: 'Online',
            online: true,
            uptime: '3d 1h',
            uptime_full: '3 days, 1 hour',
            updated_at: '2026-12-12 16:00:00',
          },
        },
        // 102 never arrives before wsTimeoutMs
      ],
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-partial',
      wsTimeoutMs: 40,
    });

    const snapshot = await client.fetchMonitorSnapshot();
    const olt102 = snapshot.olts.find((o) => o.id === 102);
    const olt101 = snapshot.olts.find((o) => o.id === 101);
    assert.equal(olt101.statusCode, 'online');
    assert.equal(olt102.statusCode, 'offline');
    assert.equal(olt102.statusLabel, 'Offline (sin respuesta)');
  });

  it('throws 502 ADMINOLT_WS_ERROR when zero monitored OLTs arrive before wsTimeoutMs', async () => {
    const mock = createAdminOltMock({
      cachedOnRefresh: [],
      wsMessages: [
        // Only excluded OLT arrives; 0 monitored OLTs arrive
        { message: { olt_id: 901, online: true } },
      ],
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-zero',
      wsTimeoutMs: 40,
    });

    await assert.rejects(
      () => client.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_WS_ERROR'
    );
    assert.equal(mock.sockets[0].closed, true);
  });

  it('throws 502 ADMINOLT_WS_ERROR when WebSocket closes prematurely with 0 monitored OLTs', async () => {
    const mock = createAdminOltMock({
      onOltRefresh: async ({ sockets }) => {
        const ws = sockets[sockets.length - 1];
        setTimeout(() => ws.close(1006, 'abnormal'), 2);
        return jsonResponse({ ok: true, cached: [] });
      },
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-premature',
      wsTimeoutMs: 2000,
    });

    await assert.rejects(
      () => client.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_WS_ERROR'
    );
  });

  it('aborts in-flight /olt/list-v2/refresh/ request when WebSocket settles early', async () => {
    let observedSignal = null;
    let signalAbortedDuringRefresh = false;

    const mock = createAdminOltMock({
      onOltRefresh: ({ signal, sockets }) => {
        observedSignal = signal;
        const ws = sockets[sockets.length - 1];
        setTimeout(() => {
          ws.sendMessage({
            message: {
              olt_id: 101,
              status: 'Online',
              online: true,
              uptime: '1d',
              uptime_full: '1 day',
              updated_at: '2026-12-12 16:00:00',
            },
          });
          ws.sendMessage({
            message: {
              olt_id: 102,
              status: 'Online',
              online: true,
              uptime: '2d',
              uptime_full: '2 days',
              updated_at: '2026-12-12 16:00:00',
            },
          });
        }, 5);

        return new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              signalAbortedDuringRefresh = true;
              resolve(jsonResponse({ ok: true, cached: [] }, { setCookies: ['late_cookie=poison; Path=/'] }));
            },
            { once: true }
          );
          // Safety timer in case abort never fires (so RED fails fast instead of hanging)
          setTimeout(() => {
            resolve(jsonResponse({ ok: true, cached: [] }));
          }, 80);
        });
      },
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-abort-refresh',
      timeoutMs: 5000,
      wsTimeoutMs: 5000,
    });

    const snapshot = await client.fetchMonitorSnapshot();
    assert.equal(snapshot.olts.length, 2);
    assert.ok(observedSignal);
    assert.equal(observedSignal.aborted, true);
    assert.equal(signalAbortedDuringRefresh, true);

    const onuCall = mock.calls.find((c) => c.path === '/onu/list/authorized-columns-v2/');
    assert.ok(onuCall);
    assert.equal(onuCall.cookieHeader.includes('late_cookie='), false);
  });
});

describe('AdminOLT client - group 4: protocol guards and single re-login', () => {
  it('throws 502 ADMINOLT_AUTH_ERROR on HTTP 203', async () => {
    const mock = createAdminOltMock({
      onOltList: async () => jsonResponse({ detail: 'auth' }, { status: 203 }),
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-203',
    });

    await assert.rejects(
      () => client.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_AUTH_ERROR'
    );
    // Must not re-login on 203
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 1);
  });

  it('throws 502 ADMINOLT_CONTRACT_ERROR on HTML 404 or 200 HTML page without leaking HTML or paths', async () => {
    for (const status of [404, 200]) {
      const mock = createAdminOltMock({
        onOltList: async () => htmlResponse('<html><body><h1>Secret Django Stacktrace /internal/path</h1></body></html>', { status }),
      });
      const client = createAdminOltClient({
        user: 'demo-noc-user',
        password: 'demo-secret-password',
        fetchImpl: mock.fetchImpl,
        webSocketFactory: mock.webSocketFactory,
        uuidFactory: () => `uuid-html-${status}`,
      });

      await assert.rejects(
        () => client.fetchMonitorSnapshot(),
        (err) =>
          err instanceof HttpError &&
          err.status === 502 &&
          err.code === 'ADMINOLT_CONTRACT_ERROR' &&
          !err.message.includes('<html>') &&
          !err.message.includes('/internal/path')
      );
    }
  });

  it('throws 502 ADMINOLT_CONTRACT_ERROR on HTTP 500 with JSON payload from /olt/list/json/ or /onu/list/authorized-columns-v2/', async () => {
    const mockOlt500 = createAdminOltMock({
      onOltList: async () => jsonResponse([], { status: 500 }),
    });
    const clientOlt500 = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mockOlt500.fetchImpl,
      webSocketFactory: mockOlt500.webSocketFactory,
      uuidFactory: () => 'uuid-olt-500',
    });

    await assert.rejects(
      () => clientOlt500.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_CONTRACT_ERROR'
    );

    const mockOnu500 = createAdminOltMock({
      onOnuSearch: async () => jsonResponse({ data: [] }, { status: 500 }),
    });
    const clientOnu500 = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mockOnu500.fetchImpl,
      webSocketFactory: mockOnu500.webSocketFactory,
      uuidFactory: () => 'uuid-onu-500',
    });

    await assert.rejects(
      () => clientOnu500.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_CONTRACT_ERROR'
    );
  });

  it('performs at most one re-login on 302 or 403 session expiry and succeeds on retry', async () => {
    let oltListCalls = 0;
    let onuSearchCalls = 0;

    // 302 expiry on /olt/list/json/
    const mock302 = createAdminOltMock({
      onOltList: async () => {
        oltListCalls += 1;
        if (oltListCalls === 1) {
          return redirectResponse('/accounts/login/?next=/olt/list/json/');
        }
        return null;
      },
    });

    const client302 = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock302.fetchImpl,
      webSocketFactory: mock302.webSocketFactory,
      uuidFactory: () => 'uuid-302',
    });

    const snap302 = await client302.fetchMonitorSnapshot();
    assert.equal(snap302.olts.length, 2);
    assert.equal(mock302.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 2);

    // 403 CSRF expiry on /onu/list/authorized-columns-v2/
    const mock403 = createAdminOltMock({
      onOnuSearch: async () => {
        onuSearchCalls += 1;
        if (onuSearchCalls === 1) {
          return htmlResponse('<html>Forbidden CSRF</html>', { status: 403 });
        }
        return null;
      },
    });

    const client403 = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock403.fetchImpl,
      webSocketFactory: mock403.webSocketFactory,
      uuidFactory: () => 'uuid-403',
    });

    const snap403 = await client403.fetchMonitorSnapshot();
    assert.equal(snap403.hubOnus.length, 4);
    assert.equal(mock403.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 2);
  });

  it('throws 502 ADMINOLT_AUTH_ERROR after exactly 1 failed login attempt (never auto-retries bad password)', async () => {
    const mock = createAdminOltMock({
      onLoginPost: async () => htmlResponse('<html>Invalid credentials</html>', { status: 200 }),
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'wrong-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-bad-pass',
    });

    await assert.rejects(
      () => client.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_AUTH_ERROR'
    );
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 1);
  });

  it('throws 502 ADMINOLT_AUTH_ERROR without retrying login when /profile/validation-permission/ returns 302 to /accounts/login/', async () => {
    const mock = createAdminOltMock({
      onValidation: async () => redirectResponse('/accounts/login/?next=/panel/'),
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-val-login-302',
    });

    await assert.rejects(
      () => client.fetchMonitorSnapshot(),
      (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_AUTH_ERROR'
    );
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 1);
  });

  it('throws 502 ADMINOLT_AUTH_ERROR without retrying login when /profile/validation-permission/ returns 302 to a cross-origin or missing Location', async () => {
    for (const badLocation of ['https://evil.example/panel/', '//evil.example/panel/', null, '']) {
      const mock = createAdminOltMock({
        onValidation: async () => redirectResponse(badLocation),
      });

      const client = createAdminOltClient({
        user: 'demo-noc-user',
        password: 'demo-secret-password',
        fetchImpl: mock.fetchImpl,
        webSocketFactory: mock.webSocketFactory,
        uuidFactory: () => 'uuid-val-cross-origin',
      });

      await assert.rejects(
        () => client.fetchMonitorSnapshot(),
        (err) => err instanceof HttpError && err.status === 502 && err.code === 'ADMINOLT_AUTH_ERROR'
      );
      assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 1);
    }
  });
});

describe('AdminOLT client - group 5: concurrent calls without cross-request promises, 45 s cache, forceRefresh, and parallel HUB ONUs', () => {
  it('handles concurrent calls cleanly without sharing cross-request promises, serves 45 s cache, and reuses open sessionid on forceRefresh', async () => {
    let currentTime = 1_700_000_000_000;
    let uuidSeq = 0;
    const mock = createAdminOltMock();

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => `uuid-cache-${++uuidSeq}`,
      now: () => currentTime,
      cacheTtlMs: 45_000,
    });

    // Concurrent calls complete independently without cross-request promise sharing
    const [a, b] = await Promise.all([client.fetchMonitorSnapshot(), client.fetchMonitorSnapshot()]);
    assert.equal(a.fromCache, false);
    assert.equal(b.fromCache, false);
    assert.equal(a.olts.length, 2);
    assert.equal(b.olts.length, 2);
    const listCallsAfterConcurrent = mock.calls.filter((c) => c.path === '/olt/list/json/').length;
    const loginCallsAfterConcurrent = mock.calls.filter(
      (c) => c.method === 'POST' && c.path === '/accounts/login/'
    ).length;

    // Within 45 s -> fromCache: true, no new HTTP calls
    currentTime += 30_000;
    const c = await client.fetchMonitorSnapshot();
    assert.equal(c.fromCache, true);
    assert.equal(mock.calls.filter((call) => call.path === '/olt/list/json/').length, listCallsAfterConcurrent);

    // forceRefresh: true -> refreshes reusing open sessionid (no new login)
    const d = await client.fetchMonitorSnapshot({ forceRefresh: true });
    assert.equal(d.fromCache, false);
    assert.equal(
      mock.calls.filter((call) => call.path === '/olt/list/json/').length,
      listCallsAfterConcurrent + 1
    );
    assert.equal(
      mock.calls.filter((call) => call.method === 'POST' && call.path === '/accounts/login/').length,
      loginCallsAfterConcurrent
    );

    // Past 45 s -> refreshes reusing open sessionid
    currentTime += 46_000;
    const e = await client.fetchMonitorSnapshot();
    assert.equal(e.fromCache, false);
    assert.equal(
      mock.calls.filter((call) => call.path === '/olt/list/json/').length,
      listCallsAfterConcurrent + 2
    );
    assert.equal(
      mock.calls.filter((call) => call.method === 'POST' && call.path === '/accounts/login/').length,
      loginCallsAfterConcurrent
    );
  });

  it('fetches the 4 HUB ONUs in parallel preserving order and performs only 1 re-login if all 4 receive 403 simultaneously', async () => {
    let activeOnuCalls = 0;
    let maxParallelOnuCalls = 0;
    let firstRound403Count = 0;

    const mock = createAdminOltMock({
      onOnuSearch: async () => {
        activeOnuCalls += 1;
        if (activeOnuCalls > maxParallelOnuCalls) {
          maxParallelOnuCalls = activeOnuCalls;
        }
        try {
          await new Promise((r) => setTimeout(r, 15));
          if (firstRound403Count < MONITORED_HUB_ONUS.length) {
            firstRound403Count += 1;
            return htmlResponse('<html>Forbidden CSRF</html>', { status: 403 });
          }
          return null;
        } finally {
          activeOnuCalls -= 1;
        }
      },
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-parallel-hub',
    });

    const snapshot = await client.fetchMonitorSnapshot();
    assert.equal(maxParallelOnuCalls, MONITORED_HUB_ONUS.length);
    assert.deepEqual(
      snapshot.hubOnus.map((h) => h.key),
      MONITORED_HUB_ONUS.map((h) => h.key)
    );
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 2);
  });

  it('caches getAdminOltClient per (baseUrl, user.toLowerCase()) and clears via resetAdminOltClients', () => {
    const env = {
      ADMINOLT_BASE_URL: 'https://wave.adminolt.com/',
      ADMINOLT_USER: 'DemoUser',
      ADMINOLT_PASSWORD: 'demo-password',
    };
    const c1 = getAdminOltClient(env);
    const c2 = getAdminOltClient({ ...env, ADMINOLT_USER: 'demouser', ADMINOLT_BASE_URL: 'https://wave.adminolt.com' });
    assert.equal(c1, c2);

    resetAdminOltClients();
    const c3 = getAdminOltClient(env);
    assert.notEqual(c1, c3);
  });
});

describe('AdminOLT client - group 6: keepAlive', () => {
  it('pings /api/onu/get-onu-dashboard-stats/ reusing open session and re-logins once on 302 or 401', async () => {
    let currentTime = 1_700_000_100_000;
    let keepAliveHits = 0;
    const mock = createAdminOltMock({
      onKeepAlive: async () => {
        keepAliveHits += 1;
        if (keepAliveHits === 2) {
          return redirectResponse('/accounts/login/');
        }
        if (keepAliveHits === 4) {
          return jsonResponse({ detail: 'unauthorized' }, { status: 401 });
        }
        return null;
      },
    });

    const client = createAdminOltClient({
      user: 'demo-noc-user',
      password: 'demo-secret-password',
      fetchImpl: mock.fetchImpl,
      webSocketFactory: mock.webSocketFactory,
      uuidFactory: () => 'uuid-ka',
      now: () => currentTime,
    });

    // Establish open session via snapshot, then keepAlive reuses it
    await client.fetchMonitorSnapshot();
    const k1 = await client.keepAlive();
    assert.deepEqual(k1, { ok: true, checkedAt: new Date(currentTime).toISOString() });
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 1);

    // 302 triggers single re-login + retry
    currentTime += 1000;
    const k2 = await client.keepAlive();
    assert.deepEqual(k2, { ok: true, checkedAt: new Date(currentTime).toISOString() });
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 2);

    // 401 triggers single re-login + retry
    currentTime += 1000;
    const k3 = await client.keepAlive();
    assert.deepEqual(k3, { ok: true, checkedAt: new Date(currentTime).toISOString() });
    assert.equal(mock.calls.filter((c) => c.method === 'POST' && c.path === '/accounts/login/').length, 3);
  });
});
