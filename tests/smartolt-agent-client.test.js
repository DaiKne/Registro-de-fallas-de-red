import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateSmartOltIngestPayload } from '../js/domain/smartOlt.js';
import {
  ALLOWED_ROUTES,
  SmartOltAgentError,
  assertAllowedRoute,
  createSmartOltAgentClient,
} from '../scripts/lib/smartoltAgentClient.mjs';

function makeToken(char = 'a') {
  return char.repeat(64);
}

function makeDashboardHtml() {
  return `
    <html>
      <body>
        <ul>
          <li><a href="/?olt_id=202">202 - OLT-HUAWEI-CARUPANO(Wavered) <span class="badge">10</span></a></li>
          <li><a href="/?olt_id=208">208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)</a></li>
        </ul>
        <script>
          window.config = { X_TOKEN: '${makeToken('a')}' };
        </script>
      </body>
    </html>
  `;
}

function makeOutageSummaryHtml({ activeDegradation = true } = {}) {
  return `
    <div class="pon-outage-section" data-section="vip" data-lazy-src="vip">
      <div class="pon-outage-section__stats">2</div>
    </div>
    <div class="pon-outage-section" data-section="partial_los" data-lazy-src="partial_los">
      <div class="pon-outage-section__stats pon-outage-section__stats--clear">0</div>
    </div>
    <div class="pon-outage-section" data-section="los" data-lazy-src="los">
      <div class="pon-outage-section__stats pon-outage-section__stats--clear">0</div>
    </div>
    <div class="pon-outage-section" data-section="power" data-lazy-src="power">
      <div class="pon-outage-section__stats">1 PON</div>
    </div>
    <div class="pon-outage-section" data-section="offline" data-lazy-src="offline">
      <div class="pon-outage-section__stats pon-outage-section__stats--clear">0</div>
    </div>
    <div class="pon-signal-degradation-section" data-lazy-src="degradation">
      ${
        activeDegradation
          ? '<div class="alert">1 ONU con degradación</div>'
          : '<div class="pon-signal-no-variation">Las señales ópticas son estables</div>'
      }
    </div>
  `;
}

function makeVipSectionHtml() {
  return `
    <table class="table pon-vip-down-table">
      <tbody>
        <tr>
          <td><span data-onu-id="5001"></span><a href="/onu/view/5001">WM0001 - VIP IN POWER PON</a> <span class="text-muted">TESTSN0001</span></td>
          <td><i class="fa fa-plug" style="color:#0064C8"></i> Fallo de energía <span class="text-muted" title="13-Dic-2026 10:00:00">10 minutos hace</span></td>
          <td>208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave) <a href="/diagnostics?olt_id=208&board=1&port=0">1 / 0</a></td>
        </tr>
        <tr>
          <td><span data-onu-id="5002"></span><a href="/onu/view/5002">WM0002 - UNIQUE VIP CLIENT</a> <span class="text-muted">TESTSN0002</span></td>
          <td><i class="fa fa-chain-broken text-red"></i> LOS <span class="text-muted" title="13-Dic-2026 10:05:00">5 minutos hace</span></td>
          <td>202 - OLT-HUAWEI-CARUPANO(Wavered) <a href="/diagnostics?olt_id=202&board=0&port=5">0 / 5</a></td>
        </tr>
      </tbody>
    </table>
  `;
}

function makePowerSectionHtml() {
  const payload = [
    {
      olt_id: 208,
      board: '1',
      port: '0',
      zone_name: 'Zona Power',
      total_onus: 30,
      affected_onus: 10,
      affected_percent: 33.3,
      since_label: '10m',
      vips: ['WM0001 - VIP IN POWER PON'],
    },
  ];
  return `<script type="application/json" class="pon-island">${JSON.stringify(payload)}</script>`;
}

function makeDegradationSectionHtml() {
  return `
    <table class="table">
      <tbody>
        <tr class="psd-row">
          <td><a href="/onu/view/7001">WM0070 - TEST SIGNAL</a></td>
          <td>202 - OLT-HUAWEI-CARUPANO(Wavered) <a href="/diagnostics?olt_id=202&board=0&port=2">0 / 2</a></td>
          <td>-28.40 dBm</td>
          <td>5m</td>
        </tr>
      </tbody>
    </table>
  `;
}

function makeHubsHtml() {
  return `
    <table><tbody>
      <tr class="valign-center">
        <td id="status_onu_1001"><i class="fa fa-globe text-green"></i></td>
        <td class="onu-list-name-col"><span class="onu-list-name-text" data-copy="WM01 - HUB-CARUPANO">WM01 - HUB-CARUPANO</span></td>
        <td>TESTSNHUB1</td>
        <td><div><small>202 - OLT-HUAWEI-CARUPANO(Wavered)</small></div> gpon-onu_0/1/1:1</td>
        <td id="signal_onu_1001"><div>-14.20 dBm</div><div>-15.00 dBm</div></td>
        <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-13 08:00:00" title="2 horas hace">13-Dic</span></td>
      </tr>
    </tbody></table>
  `;
}

function makeNodosHtml() {
  return `
    <table><tbody>
      <tr class="valign-center">
        <td id="status_onu_2001"><i class="fa fa-plug" style="color:#0064C8"></i></td>
        <td class="onu-list-name-col"><span class="onu-list-name-text">WM02 - NODO RIOMAR</span></td>
        <td>TESTSNNODO1</td>
        <td><div><small>208 - OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)</small></div> gpon-onu_0/2/3:4</td>
        <td id="signal_onu_2001"><div>-</div><div>-</div></td>
        <td class="auth-date"><span class="configured-date-change" data-status-change="2026-12-13 09:50:00" title="10 minutos hace">13-Dic</span></td>
      </tr>
    </tbody></table>
  `;
}

describe('smartoltAgentClient - route allowlist', () => {
  it('exposes frozen ALLOWED_ROUTES Set with exact 16 routes and blocks disallowed routes before fetch', () => {
    assert.equal(ALLOWED_ROUTES instanceof Set, true);
    assert.equal(Object.isFrozen(ALLOWED_ROUTES), true);
    assert.equal(ALLOWED_ROUTES.size, 16);

    const expectedRoutes = [
      'POST /auth/login',
      'GET /',
      'GET /dashboard/get_onus_stats/',
      'GET /dashboard/get_waiting_auth/',
      'GET /dashboard/get_onus_signals/',
      'GET /dashboard/get_olts_state/',
      'GET /dashboard/get_outage_pons/',
      'GET /dashboard/get_outage_section/vip',
      'GET /dashboard/get_outage_section/degradation',
      'GET /dashboard/get_outage_section/partial_los',
      'GET /dashboard/get_outage_section/los',
      'GET /dashboard/get_outage_section/power',
      'GET /dashboard/get_outage_section/offline',
      'GET /onu/get_configured_list?free_text=HUB',
      'GET /onu/get_configured_list?free_text=NODO',
      'GET /auth/logout',
    ];
    for (const route of expectedRoutes) {
      assert.equal(ALLOWED_ROUTES.has(route), true, `Missing allowed route ${route}`);
    }

    assert.equal(assertAllowedRoute('GET', '/dashboard/get_onus_stats/'), 'GET /dashboard/get_onus_stats/');
    assert.equal(
      assertAllowedRoute('GET', '/onu/get_configured_list?free_text=HUB'),
      'GET /onu/get_configured_list?free_text=HUB'
    );

    assert.throws(
      () => assertAllowedRoute('GET', '/settings/api'),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
    assert.throws(
      () => assertAllowedRoute('POST', '/dashboard/get_onus_stats/'),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
    assert.throws(
      () => assertAllowedRoute('GET', '/onu/get_configured_list?free_text=OTHER'),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
    assert.throws(
      () => assertAllowedRoute('GET', '//evil.test/auth/login'),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_ROUTE_NOT_ALLOWED'
    );
  });
});

describe('smartoltAgentClient - happy path & conditional sections', () => {
  it('logs in via 200+Refresh, waits >=500ms between calls, fetches only active outage sections, and normalizes with VIP dedup', async () => {
    const calls = [];
    const delays = [];
    let now = 1_700_000_000_000;

    const fakeFetch = async (url, init = {}) => {
      const parsed = new URL(url);
      const key = `${init.method || 'GET'} ${parsed.pathname}${parsed.search}`;
      calls.push({ key, headers: init.headers || {}, redirect: init.redirect, body: init.body });

      if (key === 'POST /auth/login') {
        assert.equal(init.redirect, 'manual');
        assert.equal(init.headers?.Referer, 'https://fibextelecom.smartolt.com/auth/login');
        assert.equal(init.headers?.Origin, 'https://fibextelecom.smartolt.com');
        assert.equal(init.headers?.['Content-Type'], 'application/x-www-form-urlencoded');
        assert.equal(init.body, 'referrer=&identity=svc_noc&password=secret_pw');
        return new Response('', {
          status: 200,
          headers: {
            Refresh: '0;url=https://fibextelecom.smartolt.com/',
            'Set-Cookie': 'fibextelecom_session=sess123; Path=/; HttpOnly; Secure; SameSite=Lax',
          },
        });
      }
      if (key === 'GET /') {
        assert.match(init.headers?.Cookie || '', /fibextelecom_session=sess123/);
        return new Response(makeDashboardHtml(), { status: 200 });
      }
      if (key === 'GET /dashboard/get_onus_stats/') {
        assert.equal(init.headers?.['X-Token'], makeToken('a'));
        assert.match(init.headers?.Cookie || '', /fibextelecom_session=sess123/);
        return Response.json({ online: 7470, offline: 159, power_fail: 251, los: 36, total_offline: 446, total_auth: 10508, disabled: 2594, updated_date: '10:00' });
      }
      if (key === 'GET /dashboard/get_waiting_auth/') {
        return Response.json({ waiting_auth: 168, gpon_waiting_auth: 168, epon_waiting_auth: 0 });
      }
      if (key === 'GET /dashboard/get_onus_signals/') {
        return Response.json({ signal_critical: '408', signal_warning: '1339', total_signal_low: 1747 });
      }
      if (key === 'GET /dashboard/get_olts_state/') {
        return Response.json({
          olts: [
            {
              id: 202,
              status_dot: 'online',
              status_title: 'En línea (contactado a las 13-Dic-2026 10:58). Ping: 3 de 3 respuestas, promedio de 44.2 ms.',
              onus_count: '3530',
            },
            { id: 208, status_dot: 'red', status_title: 'Offline', onus_count: '1200' },
          ],
        });
      }
      if (key === 'GET /dashboard/get_outage_pons/') {
        return Response.json({ status: true, count: 2, html: makeOutageSummaryHtml({ activeDegradation: true }) });
      }
      if (key === 'GET /dashboard/get_outage_section/vip') {
        return new Response(makeVipSectionHtml(), { status: 200 });
      }
      if (key === 'GET /dashboard/get_outage_section/power') {
        return new Response(makePowerSectionHtml(), { status: 200 });
      }
      if (key === 'GET /dashboard/get_outage_section/degradation') {
        return new Response(makeDegradationSectionHtml(), { status: 200 });
      }
      if (key === 'GET /onu/get_configured_list?free_text=HUB') {
        return new Response(makeHubsHtml(), { status: 200 });
      }
      if (key === 'GET /onu/get_configured_list?free_text=NODO') {
        return new Response(makeNodosHtml(), { status: 200 });
      }
      throw new Error(`Unexpected request: ${key}`);
    };

    const client = createSmartOltAgentClient({
      baseUrl: 'https://fibextelecom.smartolt.com',
      identity: 'svc_noc',
      password: 'secret_pw',
      fetchImpl: fakeFetch,
      sleepImpl: async (ms) => {
        delays.push(ms);
        now += ms;
      },
      nowImpl: () => now,
    });

    const snap = await client.collectSnapshot();

    assert.deepEqual(
      calls.map((c) => c.key),
      [
        'POST /auth/login',
        'GET /',
        'GET /dashboard/get_onus_stats/',
        'GET /dashboard/get_waiting_auth/',
        'GET /dashboard/get_onus_signals/',
        'GET /dashboard/get_olts_state/',
        'GET /dashboard/get_outage_pons/',
        'GET /dashboard/get_outage_section/vip',
        'GET /dashboard/get_outage_section/power',
        'GET /dashboard/get_outage_section/degradation',
        'GET /onu/get_configured_list?free_text=HUB',
        'GET /onu/get_configured_list?free_text=NODO',
      ]
    );
    assert.equal(delays.length, calls.length - 1);
    assert.ok(delays.every((d) => d >= 500));

    assert.equal(snap.olts.length, 2);
    assert.equal(snap.olts[0].name, 'OLT-HUAWEI-CARUPANO(Wavered)');
    assert.equal(snap.olts[0].statusCode, 'online');
    assert.equal(snap.olts[1].statusCode, 'offline');
    assert.equal(snap.hubs.length, 11);
    assert.equal(snap.hubs.find((h) => h.key === 'hub-carupano').statusCode, 'online');
    assert.equal(snap.sectoriales.length, 4);
    assert.equal(snap.sectoriales.find((s) => s.key === 'nodo-riomar').statusCode, 'power_fail');

    // VIP deduplication: WM0001 is on PON 208:1:0 which is in powerFail, so hiddenVipCount = 1
    assert.equal(snap.sections.hiddenVipCount, 1);
    assert.equal(snap.sections.vipAffected.length, 1);
    assert.equal(snap.sections.vipAffected[0].onuId, 5002);
    assert.equal(snap.sections.powerFail.length, 1);
    assert.equal(snap.sections.signalVariations.length, 1);
    assert.equal(JSON.stringify(snap).includes('TESTSN'), false);
    assert.equal(
      validateSmartOltIngestPayload({ agentHealth: { status: 'ok' }, snapshot: snap }).ok,
      true
    );

    // Second collection within sessionTtlMs reuses session without relogin
    calls.length = 0;
    now += 60_000;
    await client.collectSnapshot();
    assert.equal(calls[0].key, 'GET /dashboard/get_onus_stats/');
  });

  it('skips degradation fetch when hasLazyDegradation is false', async () => {
    const requestedPaths = [];
    const fakeFetch = async (url) => {
      const parsed = new URL(url);
      const p = `${parsed.pathname}${parsed.search}`;
      requestedPaths.push(p);
      if (p === '/auth/login') {
        return new Response('', { status: 200, headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' } });
      }
      if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
      if (p === '/dashboard/get_onus_stats/') return Response.json({ online: 1 });
      if (p === '/dashboard/get_waiting_auth/') return Response.json({ waiting_auth: 0 });
      if (p === '/dashboard/get_onus_signals/') return Response.json({ total_signal_low: 0 });
      if (p === '/dashboard/get_olts_state/') return Response.json({ olts: [] });
      if (p === '/dashboard/get_outage_pons/') {
        return Response.json({ status: true, count: 0, html: makeOutageSummaryHtml({ activeDegradation: false }) });
      }
      if (p === '/dashboard/get_outage_section/vip') return new Response('', { status: 200 });
      if (p === '/dashboard/get_outage_section/power') return new Response('', { status: 200 });
      if (p === '/onu/get_configured_list?free_text=HUB') return new Response('', { status: 200 });
      if (p === '/onu/get_configured_list?free_text=NODO') return new Response('', { status: 200 });
      throw new Error(`Should not fetch ${p}`);
    };

    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: fakeFetch,
      sleepImpl: async () => {},
      nowImpl: () => 1_700_000_000_000,
    });
    await client.collectSnapshot();
    assert.equal(requestedPaths.includes('/dashboard/get_outage_section/degradation'), false);
    assert.equal(requestedPaths.includes('/dashboard/get_outage_section/partial_los'), false);
    assert.equal(requestedPaths.includes('/dashboard/get_outage_section/los'), false);
    assert.equal(requestedPaths.includes('/dashboard/get_outage_section/offline'), false);
  });
});

describe('smartoltAgentClient - anti-IPS circuit breaker & auth edge cases', () => {
  it('single HTTP 404 aborts remaining endpoints and opens circuit breaker for 30 minutes (0 fetches during cooldown)', async () => {
    let now = 1_700_000_000_000;
    const calls = [];
    const fakeFetch = async (url) => {
      const p = new URL(url).pathname;
      calls.push(p);
      if (p === '/auth/login') {
        return new Response('', {
          status: 200,
          headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' },
        });
      }
      if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
      if (p === '/dashboard/get_onus_stats/') return Response.json({ online: 1 });
      if (p === '/dashboard/get_waiting_auth/') return new Response('Not Found', { status: 404 });
      throw new Error(`Should not reach ${p}`);
    };

    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: fakeFetch,
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_HTTP_404'
    );
    assert.deepEqual(calls, ['/auth/login', '/', '/dashboard/get_onus_stats/', '/dashboard/get_waiting_auth/']);

    const state = client.getCircuitState();
    assert.equal(state.open, true);
    assert.equal(state.reason, 'HTTP_404_IPS_GUARD');
    assert.equal(state.openedAt, 1_700_000_000_000);
    assert.equal(state.cooldownUntil, 1_700_000_000_000 + 1_800_000);

    // Within 30 min cooldown, zero fetch calls are allowed
    now += 60_000;
    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_CIRCUIT_OPEN'
    );
    assert.equal(calls.length, 4);

    // After 30 min cooldown, circuit closes
    now = 1_700_000_000_000 + 1_800_000;
    assert.equal(client.getCircuitState().open, false);
  });

  it('login 200 without Refresh header fails with SMARTOLT_LOGIN_FAILED, opens 15 min circuit, and makes 1 attempt only', async () => {
    let loginAttempts = 0;
    const now = 1_700_000_000_000;
    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async () => {
        loginAttempts += 1;
        return new Response('<html>Login failed</html>', {
          status: 200,
          headers: { 'Set-Cookie': 'fibextelecom_session=ignored; Path=/' },
        });
      },
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_LOGIN_FAILED'
    );
    assert.equal(loginAttempts, 1);
    assert.deepEqual(client.getCircuitState(), {
      open: true,
      reason: 'LOGIN_FAILED',
      openedAt: now,
      cooldownUntil: now + 900_000,
    });
  });

  it('login 200 with Refresh but missing fibextelecom_session cookie fails with SMARTOLT_LOGIN_FAILED and opens 15 min circuit', async () => {
    let loginAttempts = 0;
    const now = 1_700_000_000_000;
    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async () => {
        loginAttempts += 1;
        return new Response('', {
          status: 200,
          headers: { Refresh: '0;url=https://fibextelecom.smartolt.com/' },
        });
      },
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_LOGIN_FAILED'
    );
    assert.equal(loginAttempts, 1);
    assert.equal(client.getCircuitState().open, true);
    assert.equal(client.getCircuitState().cooldownUntil, now + 900_000);
  });

  it('307 redirect on read endpoint triggers exactly one relogin and completes cycle; second 307 opens loginCooldownMs', async () => {
    let loginCount = 0;
    let statsCount = 0;
    const now = 1_700_000_000_000;

    const fakeFetch = async (url) => {
      const p = `${new URL(url).pathname}${new URL(url).search}`;
      if (p === '/auth/login') {
        loginCount += 1;
        return new Response('', {
          status: 200,
          headers: { Refresh: '0;url=/', 'Set-Cookie': `fibextelecom_session=s${loginCount}; Path=/` },
        });
      }
      if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
      if (p === '/dashboard/get_onus_stats/') {
        statsCount += 1;
        if (statsCount === 1) {
          return new Response('', {
            status: 307,
            headers: { Location: 'https://fibextelecom.smartolt.com/auth/login?referrer=%2F' },
          });
        }
        return Response.json({ online: 50, total_auth: 55 });
      }
      if (p === '/dashboard/get_waiting_auth/') return Response.json({ waiting_auth: 0 });
      if (p === '/dashboard/get_onus_signals/') return Response.json({ total_signal_low: 0 });
      if (p === '/dashboard/get_olts_state/') return Response.json({ olts: [] });
      if (p === '/dashboard/get_outage_pons/') return Response.json({ status: true, count: 0, html: '' });
      if (p === '/onu/get_configured_list?free_text=HUB') return new Response('', { status: 200 });
      if (p === '/onu/get_configured_list?free_text=NODO') return new Response('', { status: 200 });
      throw new Error(`Unexpected ${p}`);
    };

    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: fakeFetch,
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    const snap = await client.collectSnapshot();
    assert.equal(loginCount, 2);
    assert.equal(statsCount, 2);
    assert.equal(snap.onuStats.online, 50);

    // Now test second 307 after relogin fails and opens loginCooldownMs
    let double307Logins = 0;
    const double307Client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async (url) => {
        const p = new URL(url).pathname;
        if (p === '/auth/login') {
          double307Logins += 1;
          return new Response('', {
            status: 200,
            headers: { Refresh: '0;url=/', 'Set-Cookie': `fibextelecom_session=d${double307Logins}; Path=/` },
          });
        }
        if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
        return new Response('', { status: 307, headers: { Location: '/auth/login' } });
      },
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    await assert.rejects(
      () => double307Client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_LOGIN_FAILED'
    );
    assert.equal(double307Logins, 2);
    assert.equal(double307Client.getCircuitState().open, true);
    assert.equal(double307Client.getCircuitState().cooldownUntil, now + 900_000);
  });

  it('429 with Retry-After opens circuit breaker for clamped cooldown [10s..1800s] and defaults to 60s', async () => {
    const cases = [
      { header: '120', expectedMs: 120_000 },
      { header: '3', expectedMs: 10_000 },
      { header: '9999', expectedMs: 1_800_000 },
      { header: null, expectedMs: 60_000 },
    ];

    for (const tc of cases) {
      const now = 1_700_000_000_000;
      const client = createSmartOltAgentClient({
        identity: 'svc',
        password: 'pw',
        fetchImpl: async (url) => {
          const p = new URL(url).pathname;
          if (p === '/auth/login') {
            return new Response('', {
              status: 200,
              headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' },
            });
          }
          if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
          const headers = tc.header !== null ? { 'Retry-After': tc.header } : {};
          return new Response('Too many requests', { status: 429, headers });
        },
        sleepImpl: async () => {},
        nowImpl: () => now,
      });

      await assert.rejects(
        () => client.collectSnapshot(),
        (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_RATE_LIMITED'
      );
      const state = client.getCircuitState();
      assert.equal(state.open, true);
      assert.equal(state.cooldownUntil, now + tc.expectedMs);
    }
  });

  it('network/timeout errors open circuit for 900s first, then 1800s on consecutive failures', async () => {
    let now = 1_700_000_000_000;
    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_NETWORK_ERROR'
    );
    assert.equal(client.getCircuitState().reason, 'NETWORK_OR_IPS_BLOCK');
    assert.equal(client.getCircuitState().cooldownUntil, now + 900_000);

    // Advance past first cooldown and fail again -> consecutive failure escalates to 1_800_000 ms
    now += 900_001;
    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_NETWORK_ERROR'
    );
    assert.equal(client.getCircuitState().cooldownUntil, now + 1_800_000);
  });

  it('rejects concurrent collectSnapshot calls with SMARTOLT_BUSY and handles logout cleanly', async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const logoutCalls = [];

    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async (url) => {
        const p = `${new URL(url).pathname}${new URL(url).search}`;
        if (p === '/auth/login') {
          await firstGate;
          return new Response('', {
            status: 200,
            headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' },
          });
        }
        if (p === '/') return new Response(makeDashboardHtml(), { status: 200 });
        if (p === '/dashboard/get_onus_stats/') return Response.json({ online: 1 });
        if (p === '/dashboard/get_waiting_auth/') return Response.json({ waiting_auth: 0 });
        if (p === '/dashboard/get_onus_signals/') return Response.json({ total_signal_low: 0 });
        if (p === '/dashboard/get_olts_state/') return Response.json({ olts: [] });
        if (p === '/dashboard/get_outage_pons/') return Response.json({ status: true, count: 0, html: '' });
        if (p === '/onu/get_configured_list?free_text=HUB') return new Response('', { status: 200 });
        if (p === '/onu/get_configured_list?free_text=NODO') return new Response('', { status: 200 });
        if (p === '/auth/logout') {
          logoutCalls.push(p);
          return new Response('', { status: 200 });
        }
        throw new Error(`Unexpected ${p}`);
      },
      sleepImpl: async () => {},
      nowImpl: () => 1_700_000_000_000,
    });

    const p1 = client.collectSnapshot();
    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_BUSY'
    );
    releaseFirst();
    await p1;

    await client.logout();
    assert.deepEqual(logoutCalls, ['/auth/logout']);

    // Second logout when jar is empty should not call /auth/logout again
    await client.logout();
    assert.equal(logoutCalls.length, 1);
  });

  it('skips GET /auth/logout when circuit breaker is open due to 404 IPS guard', async () => {
    const calls = [];
    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async (url) => {
        const p = new URL(url).pathname;
        calls.push(p);
        if (p === '/auth/login') {
          return new Response('', {
            status: 200,
            headers: { Refresh: '0;url=/', 'Set-Cookie': 'fibextelecom_session=s1; Path=/' },
          });
        }
        if (p === '/') return new Response('', { status: 404 });
        throw new Error(`Unexpected ${p}`);
      },
      sleepImpl: async () => {},
      nowImpl: () => 1_700_000_000_000,
    });

    await assert.rejects(
      () => client.collectSnapshot(),
      (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_HTTP_404'
    );
    await client.logout();
    assert.deepEqual(calls, ['/auth/login', '/']);
  });

  it('treats local DNS/offline errors as SMARTOLT_LOCAL_OFFLINE without opening circuit or escalating IPS failures', async () => {
    const now = 1_700_000_000_000;
    const localErrors = [
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('getaddrinfo ENOTFOUND fibextelecom.smartolt.com'), { code: 'ENOTFOUND' }),
      }),
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }),
      }),
      Object.assign(new TypeError('fetch failed'), {
        cause: new AggregateError(
          [
            Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }),
            Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }),
          ],
          'All local routes failed'
        ),
      }),
    ];

    let idx = 0;
    let shouldSucceedWithIpsError = false;
    const client = createSmartOltAgentClient({
      identity: 'svc',
      password: 'pw',
      fetchImpl: async () => {
        if (shouldSucceedWithIpsError) {
          const err = new TypeError('fetch failed');
          err.cause = Object.assign(new Error('Connect Timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
          throw err;
        }
        throw localErrors[idx++];
      },
      sleepImpl: async () => {},
      nowImpl: () => now,
    });

    const expectedCodes = ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'];
    for (const expectedCode of expectedCodes) {
      await assert.rejects(
        () => client.collectSnapshot(),
        (err) =>
          err instanceof SmartOltAgentError &&
          err.code === 'SMARTOLT_LOCAL_OFFLINE' &&
          err.reason === 'LOCAL_NETWORK_OFFLINE' &&
          err.networkCode === expectedCode
      );
      assert.equal(client.getCircuitState().open, false);
    }

    // Subsequent real timeout/IPS error must still start at FIRST_NETWORK_COOLDOWN_MS (900s), not 1800s
    shouldSucceedWithIpsError = true;
    await assert.rejects(
      () => client.collectSnapshot(),
      (err) =>
        err instanceof SmartOltAgentError &&
        err.code === 'SMARTOLT_NETWORK_ERROR' &&
        err.networkCode === 'UND_ERR_CONNECT_TIMEOUT'
    );
    assert.equal(client.getCircuitState().open, true);
    assert.equal(client.getCircuitState().reason, 'NETWORK_OR_IPS_BLOCK');
    assert.equal(client.getCircuitState().cooldownUntil, now + 900_000);
  });

  it('opens NETWORK_OR_IPS_BLOCK (900s -> 1800s) and exposes networkCode for UND_ERR_CONNECT_TIMEOUT, ECONNRESET, AbortError, and mixed AggregateError', async () => {
    const cases = [
      {
        name: 'UND_ERR_CONNECT_TIMEOUT',
        makeErr: () =>
          Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('Connect Timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
          }),
        expectedNetworkCode: 'UND_ERR_CONNECT_TIMEOUT',
      },
      {
        name: 'ECONNRESET',
        makeErr: () =>
          Object.assign(new TypeError('fetch failed'), {
            cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
          }),
        expectedNetworkCode: 'ECONNRESET',
      },
      {
        name: 'AbortError',
        makeErr: () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
        expectedNetworkCode: 'AbortError',
      },
      {
        name: 'mixed AggregateError (ENETUNREACH + ETIMEDOUT)',
        makeErr: () =>
          Object.assign(new TypeError('fetch failed'), {
            cause: new AggregateError(
              [
                Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }),
                Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
              ],
              'Mixed failure'
            ),
          }),
        expectedNetworkCode: 'ETIMEDOUT',
      },
    ];

    for (const tc of cases) {
      let now = 1_700_000_000_000;
      const client = createSmartOltAgentClient({
        identity: 'svc',
        password: 'pw',
        fetchImpl: async () => {
          throw tc.makeErr();
        },
        sleepImpl: async () => {},
        nowImpl: () => now,
      });

      await assert.rejects(
        () => client.collectSnapshot(),
        (err) =>
          err instanceof SmartOltAgentError &&
          err.code === 'SMARTOLT_NETWORK_ERROR' &&
          err.networkCode === tc.expectedNetworkCode
      );
      assert.equal(client.getCircuitState().open, true, tc.name);
      assert.equal(client.getCircuitState().reason, 'NETWORK_OR_IPS_BLOCK', tc.name);
      assert.equal(client.getCircuitState().cooldownUntil, now + 900_000, tc.name);

      now += 900_001;
      await assert.rejects(
        () => client.collectSnapshot(),
        (err) => err instanceof SmartOltAgentError && err.code === 'SMARTOLT_NETWORK_ERROR'
      );
      assert.equal(client.getCircuitState().cooldownUntil, now + 1_800_000, tc.name);
    }
  });
});
