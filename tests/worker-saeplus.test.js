import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { HttpError } from '../worker/errors.js';
import {
  createSaePlusClient,
  getSaePlusClient,
  normalizeSaeOrder,
  parseSlaFromColor,
  resetSaePlusClients,
} from '../worker/saePlusClient.js';

function makeHeaders({ setCookies = [], contentType = 'application/json; charset=utf-8' } = {}) {
  return {
    get(name) {
      if (String(name).toLowerCase() === 'content-type') return contentType;
      if (String(name).toLowerCase() === 'set-cookie') return setCookies.join(', ');
      return null;
    },
    getSetCookie() {
      return [...setCookies];
    },
  };
}

function jsonResponse(payload, { status = 200, setCookies = [] } = {}) {
  const bodyText = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ setCookies, contentType: 'application/json; charset=utf-8' }),
    text: async () => bodyText,
    json: async () => payload,
  };
}

function htmlResponse(html, { status = 200, setCookies = [] } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ setCookies, contentType: 'text/html; charset=utf-8' }),
    text: async () => html,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  };
}

function createSaeMock({
  camposList = [
    { data: 'nro_contrato', title: 'N° Abonado', mostrar: 't', sql: 'IMP002', tabla_campo: 'contrato' },
    { data: 'nro_orden', title: 'Nro Orden', mostrar: 't', sql: 'IMP001', tabla_campo: 'ordenes' },
    { data: 'calificacion', title: 'Calificación', mostrar: 'f', sql: 'IMP031', tabla_campo: 'ordenes' },
  ],
  rows = [
    {
      id_orden: 'ORD001',
      nro_orden: 'WM1001',
      nro_contrato: 'WM000100',
      cliente: '  Abonado Demo Uno  ',
      status_orden: 'CREADA',
      nombre_tipo_orden: 'ORDEN DE SERVICIOS',
      nombre_det_orden: 'REVISAR EQUIPO',
      fecha_orden: '11/12/2026',
      fecha_compromiso: '11/12/2026',
      detalle_orden: '  Sin enlace en ONT  ',
      nombre_franq: 'WAVE MGTA',
      nombre_ciudad: 'PORLAMAR',
      nombre_sector: 'CENTRO',
      nombre_grupo: null,
      nombre_razon: null,
      tiempo_atencion: '24 horas',
      tiempo_transcurrido: '4 horas',
      histrech: 'f',
      color: "<i style='color:#FCB322;' class='fa fa-circle fa-2x'></i>",
    },
  ],
  recordsTotal = rows.length,
  onDatatable,
  onCampos,
  onLogin,
  delayDatatableMs = 0,
} = {}) {
  const calls = [];
  let activeCalls = 0;
  let maxConcurrent = 0;
  let sessionValid = false;
  let hasDevice = false;

  const fetchImpl = async (url, opts = {}) => {
    activeCalls += 1;
    if (activeCalls > maxConcurrent) maxConcurrent = activeCalls;

    try {
      const parsedUrl = new URL(url);
      const path = parsedUrl.pathname;
      const method = String(opts.method || 'GET').toUpperCase();
      const cookieHeader = String(opts.headers?.Cookie || opts.headers?.cookie || '');
      const bodyStr = typeof opts.body === 'string' ? opts.body : String(opts.body || '');
      const form = new URLSearchParams(bodyStr);
      calls.push({ path, method, cookieHeader, headers: opts.headers || {}, form });

      if (method === 'GET' && path === '/') {
        sessionValid = true;
        return htmlResponse('<html>login</html>', {
          setCookies: [
            'PHPSESSID=sess-1; path=/; HttpOnly; Secure; SameSite=Lax',
            'Secure; HttpOnly; SameSite=Strict',
          ],
        });
      }

      if (method === 'POST' && path === '/Seguridad/cargador.php') {
        assert.equal(form.get('data[accion]'), 'cargar_formulario');
        assert.equal(form.get('data[form]'), 'login');
        return htmlResponse('<form id="f1"></form>', {
          setCookies: ['XSRF-TOKEN=xsrf-1; path=/; Secure; SameSite=Lax'],
        });
      }

      if (method === 'POST' && path === '/controlador.php') {
        const params = JSON.parse(form.get('parametros') || '[]');
        assert.equal(params.length, 1);
        const { clase, accion, datos } = params[0];

        if (clase === 'Seguridad' && accion === 'iniciar_sesion') {
          if (onLogin) {
            const custom = await onLogin({ datos, cookieHeader, calls });
            if (custom) return custom;
          }
          hasDevice = true;
          return jsonResponse(
            { success: true, retorno: { id_usuario: 'USR_DEMO' } },
            { setCookies: ['id_dispositivo=dev_abc123; path=/; SameSite=Lax'] }
          );
        }

        if (!sessionValid || !hasDevice || !cookieHeader.includes('id_dispositivo=')) {
          return jsonResponse({ success: true, retorno: false });
        }

        if (clase === 'ordenes_tecnicos' && accion === 'cargar_campos_listado') {
          if (onCampos) {
            const custom = await onCampos({ datos, cookieHeader, calls });
            if (custom) return custom;
          }
          return jsonResponse({ success: true, retorno: camposList });
        }

        if (clase === 'Seguridad' && accion === 'session_activa') {
          return jsonResponse({ success: true, retorno: '12:00:00' });
        }

        throw new Error(`Unexpected action ${clase}.${accion}`);
      }

      if (method === 'POST' && path === '/controlador_datatable.php') {
        if (delayDatatableMs > 0) {
          await new Promise((r) => setTimeout(r, delayDatatableMs));
        }
        if (!sessionValid || !hasDevice || !cookieHeader.includes('id_dispositivo=')) {
          return jsonResponse({ success: true, retorno: false, data: [] });
        }
        const dtDatos = JSON.parse(form.get('datos') || '{}');
        if (onDatatable) {
          const custom = await onDatatable({
            dtDatos,
            cookieHeader,
            calls,
            invalidateSession: () => {
              sessionValid = false;
              hasDevice = false;
            },
          });
          if (custom) return custom;
        }
        return jsonResponse({
          draw: 1,
          recordsTotal,
          recordsFiltered: String(recordsTotal),
          data: rows,
        });
      }

      throw new Error(`Unexpected request ${method} ${path}`);
    } finally {
      activeCalls -= 1;
    }
  };

  return {
    fetchImpl,
    calls,
    getMaxConcurrent: () => maxConcurrent,
    invalidateSession: () => {
      sessionValid = false;
      hasDevice = false;
    },
  };
}

afterEach(() => {
  resetSaePlusClients();
});

describe('worker/saePlusClient SLA & normalization', () => {
  it('parseSlaFromColor maps known hex colors and rejects malformed or XSS input', () => {
    assert.deepEqual(
      parseSlaFromColor("<i style='color:#A9D86E;' class='fa fa-circle fa-2x'></i>"),
      { code: 'ok', label: 'Con tiempo' }
    );
    assert.deepEqual(
      parseSlaFromColor('<i style="color: #fcb322"></i>'),
      { code: 'ok', label: 'Con tiempo' }
    );
    assert.deepEqual(
      parseSlaFromColor("<i style='color:#FF6C60;'></i>"),
      { code: 'danger', label: 'Vencida' }
    );
    assert.deepEqual(parseSlaFromColor('<script>alert(1)</script>'), {
      code: 'unknown',
      label: 'Sin indicador',
    });
    assert.deepEqual(parseSlaFromColor(null), {
      code: 'unknown',
      label: 'Sin indicador',
    });
  });

  it('normalizeSaeOrder trims fields, strips raw color HTML, and normalizes flags', () => {
    const normalized = normalizeSaeOrder({
      id_orden: ' WM_ID_1 ',
      nro_orden: ' WM18778 ',
      nro_contrato: ' WM001867 ',
      cliente: '  <script>alert(1)</script>  ',
      status_orden: ' CREADA ',
      nombre_tipo_orden: ' ORDEN DE SERVICIOS ',
      nombre_det_orden: ' SOPORTE ',
      fecha_orden: '11/12/2026',
      fecha_compromiso: '11/12/2026',
      detalle_orden: '  Falla reportada  ',
      nombre_franq: ' WAVE MGTA ',
      nombre_ciudad: ' PORLAMAR ',
      nombre_sector: ' CENTRO ',
      nombre_grupo: null,
      nombre_razon: undefined,
      tiempo_atencion: '24 horas',
      tiempo_transcurrido: '4 horas',
      histrech: 't',
      color: "<i style='color:#FF6C60;' class='fa fa-circle fa-2x'></i>",
    });

    assert.deepEqual(normalized, {
      idOrden: 'WM_ID_1',
      nroOrden: 'WM18778',
      nroContrato: 'WM001867',
      cliente: '<script>alert(1)</script>',
      statusOrden: 'CREADA',
      tipoOrden: 'ORDEN DE SERVICIOS',
      detalleTipoOrden: 'SOPORTE',
      fechaOrden: '11/12/2026',
      horaOrden: '',
      createdAt: '',
      fechaCompromiso: '11/12/2026',
      observacion: 'Falla reportada',
      franquicia: 'WAVE MGTA',
      ciudad: 'PORLAMAR',
      sector: 'CENTRO',
      grupoTrabajo: '',
      razon: '',
      tiempoAtencion: '24 horas',
      tiempoTranscurrido: '240 min',
      sla: 'danger',
      slaLabel: 'Vencida',
      hasRejections: true,
    });
    assert.equal('color' in normalized, false);

    // 10 min (< 15 min threshold) => ok / Con tiempo even if raw color was #FCB322
    const okOrder = normalizeSaeOrder({
      id_orden: 'OK1',
      tiempo_transcurrido: '10 min',
      color: "<i style='color:#FCB322;'></i>",
    });
    assert.equal(okOrder.tiempoTranscurrido, '10 min');
    assert.equal(okOrder.sla, 'ok');
    assert.equal(okOrder.slaLabel, 'Con tiempo');

    // 15 min (>= 15 min threshold) => danger / Vencida even if raw color was #A9D86E
    const expiredOrder = normalizeSaeOrder({
      id_orden: 'EXP1',
      tiempo_transcurrido: '15 min',
      color: "<i style='color:#A9D86E;'></i>",
    });
    assert.equal(expiredOrder.tiempoTranscurrido, '15 min');
    assert.equal(expiredOrder.sla, 'danger');
    assert.equal(expiredOrder.slaLabel, 'Vencida');

    // "0 horas" falls back to creation timestamp when hora_orden is provided
    const nowMs = Date.UTC(2026, 11, 12, 16, 20, 0); // 12:20 Caracas (UTC-4)
    const zeroHoursWithCreation = normalizeSaeOrder(
      {
        id_orden: 'CR1',
        fecha_orden: '12/12/2026',
        hora_orden: '12:08',
        tiempo_transcurrido: '0 horas',
        color: "<i style='color:#A9D86E;'></i>",
      },
      nowMs
    );
    assert.equal(zeroHoursWithCreation.tiempoTranscurrido, '12 min');
    assert.equal(zeroHoursWithCreation.horaOrden, '12:08:00');
    assert.equal(zeroHoursWithCreation.createdAt, '2026-12-12T16:08:00.000Z');
    assert.equal(zeroHoursWithCreation.sla, 'ok');
    assert.equal(zeroHoursWithCreation.slaLabel, 'Con tiempo');

    // Creation timestamp ALWAYS takes priority over coarse SaePlus tiempo_transcurrido ("1 hora", "4 horas", etc.)
    const queryMs = Date.UTC(2026, 11, 14, 14, 10, 0); // 10:10:00 Caracas (UTC-4)
    const overrideCoarseElapsed = normalizeSaeOrder(
      {
        id_orden: 'CR_OVERRIDE',
        fecha_orden: '14/12/2026',
        hora_emi: '09:05:25 AM',
        tiempo_transcurrido: '1 hora',
        color: "<i style='color:#FCB322;'></i>",
      },
      queryMs
    );
    assert.equal(overrideCoarseElapsed.horaOrden, '09:05:25');
    assert.equal(overrideCoarseElapsed.createdAt, '2026-12-14T13:05:25.000Z');
    assert.equal(overrideCoarseElapsed.tiempoTranscurrido, '64 min');
    assert.equal(overrideCoarseElapsed.sla, 'danger');
    assert.equal(overrideCoarseElapsed.slaLabel, 'Vencida');

    // 12-hour PM format + 14 min vs 15 min boundary
    const pmOrder14 = normalizeSaeOrder(
      {
        id_orden: 'CR_PM14',
        fecha_orden: '2026-12-14 01:00:00 PM',
        tiempo_transcurrido: '0 horas',
      },
      Date.UTC(2026, 11, 14, 17, 14, 30) // 13:14:30 Caracas
    );
    assert.equal(pmOrder14.horaOrden, '13:00:00');
    assert.equal(pmOrder14.tiempoTranscurrido, '14 min');
    assert.equal(pmOrder14.sla, 'ok');

    const pmOrder15 = normalizeSaeOrder(
      {
        id_orden: 'CR_PM15',
        fecha_orden: '14/12/2026',
        hora_emi: '01:00 PM',
        tiempo_transcurrido: '0 horas',
      },
      Date.UTC(2026, 11, 14, 17, 15, 0) // 13:15:00 Caracas
    );
    assert.equal(pmOrder15.tiempoTranscurrido, '15 min');
    assert.equal(pmOrder15.sla, 'danger');

    // Minor negative clock skew (within 5 min) clamps cleanly to 0 min
    const skewOrder = normalizeSaeOrder(
      {
        id_orden: 'CR_SKEW',
        fecha_orden: '14/12/2026',
        hora_emi: '10:02:00',
        tiempo_transcurrido: '0 horas',
      },
      Date.UTC(2026, 11, 14, 14, 0, 0) // 10:00:00 Caracas (2 min before server clock)
    );
    assert.equal(skewOrder.tiempoTranscurrido, '0 min');
    assert.equal(skewOrder.sla, 'ok');
  });
});

describe('worker/saePlusClient protocol, caching, and error guards', () => {
  it('throws 503 SAE_NOT_CONFIGURED before making network calls when credentials are missing', async () => {
    let called = false;
    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: '',
      password: '',
      fetchImpl: async () => {
        called = true;
        return jsonResponse({});
      },
    });

    await assert.rejects(
      () => client.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 503);
        assert.equal(err.code, 'SAE_NOT_CONFIGURED');
        return true;
      }
    );
    assert.equal(called, false);
  });

  it('executes full login, loads ASIGNAR_IMPRIMIR_ORDEN columns, and fetches datatable orders', async () => {
    const mock = createSaeMock();
    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
      now: () => 1_700_000_000_000,
    });

    const result = await client.fetchAsignarImprimirOrdenes();
    assert.equal(result.fromCache, false);
    assert.equal(result.totalCount, 1);
    assert.equal(result.returnedCount, 1);
    assert.equal(result.truncated, false);
    assert.equal(result.fetchedAt, new Date(1_700_000_000_000).toISOString());
    assert.equal(result.orders[0].nroOrden, 'WM1001');
    assert.equal(result.orders[0].tiempoTranscurrido, '240 min');
    assert.equal(result.orders[0].sla, 'danger');
    assert.equal(result.orders[0].slaLabel, 'Vencida');

    assert.equal(mock.calls.length, 5);
    assert.deepEqual(
      mock.calls.map((c) => `${c.method} ${c.path}`),
      [
        'GET /',
        'POST /Seguridad/cargador.php',
        'POST /controlador.php',
        'POST /controlador.php',
        'POST /controlador_datatable.php',
      ]
    );

    const loginCall = mock.calls[2];
    const loginParams = JSON.parse(loginCall.form.get('parametros'))[0];
    const expectedMd5 = crypto.createHash('md5').update('DemoPassword123').digest('hex');
    const expectedSha1 = crypto.createHash('sha1').update(expectedMd5).digest('hex');
    assert.equal(loginParams.datos.login, 'DEMO_USER');
    assert.equal(loginParams.datos.empresa, 'wave');
    assert.equal(loginParams.datos.pass_key, expectedSha1);
    assert.equal(loginParams.datos.key_to_sms, expectedMd5);
    assert.equal(loginParams.datos.csrf_token, 'xsrf-1');

    const dtCall = mock.calls[4];
    assert.ok(dtCall.cookieHeader.includes('PHPSESSID=sess-1'));
    assert.ok(dtCall.cookieHeader.includes('XSRF-TOKEN=xsrf-1'));
    assert.ok(dtCall.cookieHeader.includes('id_dispositivo=dev_abc123'));
    assert.equal(dtCall.cookieHeader.includes('Secure='), false);

    const dtPayload = JSON.parse(dtCall.form.get('datos'));
    assert.equal(dtPayload.clase, 'ordenes_tecnicos');
    assert.equal(dtPayload.accion, 'LitsdoAsiganrImprimirOrden_new');
    assert.equal(dtPayload.tipo_fecha, 'ORDEN');
    assert.equal(dtPayload.length, 500);
    assert.deepEqual(dtPayload.datos_tabla_c, [
      { data: 'nro_contrato', sql: 'IMP002', tabla: 'contrato' },
      { data: 'nro_orden', sql: 'IMP001', tabla: 'ordenes' },
    ]);
  });

  it('handles concurrent calls without cross-request promises, serves 45s cache, and bypasses cache only on forceRefresh', async () => {
    let clock = 1_700_000_000_000;
    const mock = createSaeMock({ delayDatatableMs: 25 });
    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
      now: () => clock,
    });

    const [r1, r2] = await Promise.all([
      client.fetchAsignarImprimirOrdenes(),
      client.fetchAsignarImprimirOrdenes(),
    ]);
    assert.equal(r1.orders.length, 1);
    assert.equal(r2.orders.length, 1);
    const dtCallsAfterConcurrent = mock.calls.filter((c) => c.path === '/controlador_datatable.php').length;
    const loginCallsAfterConcurrent = mock.calls.filter((c) => c.path === '/').length;

    clock += 10_000;
    const cached = await client.fetchAsignarImprimirOrdenes();
    assert.equal(cached.fromCache, true);
    assert.equal(
      mock.calls.filter((c) => c.path === '/controlador_datatable.php').length,
      dtCallsAfterConcurrent
    );

    const forced = await client.fetchAsignarImprimirOrdenes({ forceRefresh: true });
    assert.equal(forced.fromCache, false);
    assert.equal(
      mock.calls.filter((c) => c.path === '/controlador_datatable.php').length,
      dtCallsAfterConcurrent + 1
    );
    // Reuses existing session and cached columns (no re-login, no second cargar_campos_listado)
    assert.equal(mock.calls.filter((c) => c.path === '/').length, loginCallsAfterConcurrent);
  });

  it('re-logins once when session expires on read, and never retries when iniciar_sesion fails', async () => {
    let dtAttempt = 0;
    const mock = createSaeMock({
      onDatatable: ({ invalidateSession }) => {
        dtAttempt += 1;
        if (dtAttempt === 1) {
          invalidateSession();
          return jsonResponse({ success: true, retorno: false });
        }
        return null;
      },
    });
    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
    });

    const res = await client.fetchAsignarImprimirOrdenes();
    assert.equal(res.orders.length, 1);
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 2);

    // Invalid credentials must NEVER auto-retry login
    const badLoginMock = createSaeMock({
      onLogin: () => jsonResponse({ success: false, error: 'Usuario o contraseña incorrecta' }),
    });
    const badClient = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'WrongPassword',
      fetchImpl: badLoginMock.fetchImpl,
    });
    await assert.rejects(
      () => badClient.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_AUTH_ERROR');
        return true;
      }
    );
    assert.equal(
      badLoginMock.calls.filter(
        (c) => c.path === '/controlador.php' && c.form.get('parametros')?.includes('iniciar_sesion')
      ).length,
      1
    );
  });

  it('maps PHP Fatal Error HTML to 502 SAE_CONTRACT_ERROR without leaking server paths', async () => {
    const mock = createSaeMock({
      onDatatable: () =>
        htmlResponse(
          "<b>Fatal error</b>: Uncaught Exception: El método 'x' no existe in /var/www/html/saeplus/controlador.php:281"
        ),
    });
    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
    });

    await assert.rejects(
      () => client.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_CONTRACT_ERROR');
        assert.equal(err.message.includes('/var/www/html'), false);
        return true;
      }
    );
  });

  it('getSaePlusClient reuses client instances per tenant+user key and resetSaePlusClients clears them', () => {
    const env = {
      SAE_BASE_URL: 'https://fibextelecom.saeplus.com',
      SAE_EMPRESA: 'wave',
      SAE_USER: 'demo_user',
      SAE_PASSWORD: 'DemoPassword123',
    };
    const a = getSaePlusClient(env);
    const b = getSaePlusClient(env);
    assert.equal(a, b);
    resetSaePlusClients();
    const c = getSaePlusClient(env);
    assert.notEqual(a, c);
  });

  it('uses max(orders.length, recordsTotal, recordsFiltered) to compute totalCount and truncated flag', async () => {
    const mock = createSaeMock({
      onDatatable: () =>
        jsonResponse({
          draw: 1,
          recordsTotal: 1,
          recordsFiltered: '250',
          data: [
            {
              id_orden: 'ORD_TRUNC',
              nro_orden: 'WM9999',
              nro_contrato: 'WM0001',
              cliente: 'Abonado Truncado',
              status_orden: 'CREADA',
              color: "<i style='color:#A9D86E;'></i>",
            },
          ],
        }),
    });

    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
    });

    const res = await client.fetchAsignarImprimirOrdenes();
    assert.equal(res.totalCount, 250);
    assert.equal(res.returnedCount, 1);
    assert.equal(res.truncated, true);
  });

  it('aborts before iniciar_sesion when GET / fails or omits PHPSESSID, or when cargador.php returns 5xx', async () => {
    const calls1 = [];
    const clientNoCookie = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: async (url) => {
        calls1.push(new URL(url).pathname);
        return htmlResponse('<html>maintenance</html>', { status: 503, setCookies: [] });
      },
    });
    await assert.rejects(
      () => clientNoCookie.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_UPSTREAM_ERROR');
        return true;
      }
    );
    assert.deepEqual(calls1, ['/']);

    const calls2 = [];
    const clientNoSession = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: async (url) => {
        calls2.push(new URL(url).pathname);
        return htmlResponse('<html>ok without cookie</html>', { status: 200, setCookies: [] });
      },
    });
    await assert.rejects(
      () => clientNoSession.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_CONTRACT_ERROR');
        return true;
      }
    );
    assert.deepEqual(calls2, ['/']);

    const calls3 = [];
    const clientBadCargador = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: async (url) => {
        const p = new URL(url).pathname;
        calls3.push(p);
        if (p === '/') {
          return htmlResponse('<html>login</html>', {
            status: 200,
            setCookies: ['PHPSESSID=sess-ok; path=/; HttpOnly'],
          });
        }
        return htmlResponse('Bad Gateway', { status: 502 });
      },
    });
    await assert.rejects(
      () => clientBadCargador.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_UPSTREAM_ERROR');
        return true;
      }
    );
    assert.deepEqual(calls3, ['/', '/Seguridad/cargador.php']);
  });

  it('keepAlive authenticates when cold, extends session activity past initial TTL, and re-logins once if expired', async () => {
    let clock = 1_700_000_000_000;
    let expireNextPing = false;
    let pingCount = 0;

    const mock = createSaeMock({
      onDatatable: null,
    });
    const baseFetch = mock.fetchImpl;
    const wrappedFetch = async (url, opts) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/controlador.php') {
        const bodyStr = typeof opts.body === 'string' ? opts.body : String(opts.body || '');
        const form = new URLSearchParams(bodyStr);
        const params = JSON.parse(form.get('parametros') || '[]');
        if (params[0]?.clase === 'Seguridad' && params[0]?.accion === 'session_activa') {
          pingCount += 1;
          if (expireNextPing) {
            expireNextPing = false;
            mock.invalidateSession();
            return jsonResponse({ success: true, retorno: false });
          }
          return jsonResponse({ success: true, retorno: '12:34:56' });
        }
      }
      return baseFetch(url, opts);
    };

    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: wrappedFetch,
      now: () => clock,
      sessionTtlMs: 3600_000,
    });

    // 1. Cold keepAlive logs in once and pings session_activa
    const ping1 = await client.keepAlive();
    assert.deepEqual(ping1, { ok: true, serverTime: '12:34:56' });
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 1);
    assert.equal(pingCount, 1);

    // 2. +50 min: keepAlive reuses session and extends lastActivityAt
    clock += 50 * 60_000;
    const ping2 = await client.keepAlive();
    assert.deepEqual(ping2, { ok: true, serverTime: '12:34:56' });
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 1);
    assert.equal(pingCount, 2);

    // 3. +30 min later (80 min after login, 30 min after last keepAlive): fetch reuses same session
    clock += 30 * 60_000;
    const ordersRes = await client.fetchAsignarImprimirOrdenes();
    assert.equal(ordersRes.orders.length, 1);
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 1);

    // 4. If session_activa returns retorno:false, keepAlive re-logins once and succeeds
    expireNextPing = true;
    const ping3 = await client.keepAlive();
    assert.deepEqual(ping3, { ok: true, serverTime: '12:34:56' });
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 2);
  });

  it('recovers when datatable returns HTTP 200 success:false/error on dead session and refuses to cache 0 orders on persistent failure', async () => {
    let dtAttempt = 0;
    const mock = createSaeMock({
      onDatatable: ({ invalidateSession }) => {
        dtAttempt += 1;
        if (dtAttempt === 1) {
          invalidateSession();
          return jsonResponse({
            draw: 1,
            recordsTotal: 0,
            recordsFiltered: null,
            data: [],
            success: false,
            error: '<br/>ERROR DE BASE DE DATOS:<br/>SAEPLUS Fallo al ejecutar',
          });
        }
        return null;
      },
    });

    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: mock.fetchImpl,
    });

    const recovered = await client.fetchAsignarImprimirOrdenes();
    assert.equal(recovered.orders.length, 1);
    assert.equal(recovered.orders[0].nroOrden, 'WM1001');
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 2);

    // Persistent success:false/error after retry must throw 502 and never cache an empty snapshot
    const alwaysBrokenMock = createSaeMock({
      onDatatable: () =>
        jsonResponse({
          draw: 1,
          recordsTotal: 0,
          recordsFiltered: null,
          data: [],
          success: false,
          error: 'ERROR DE BASE DE DATOS',
        }),
    });
    const brokenClient = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: alwaysBrokenMock.fetchImpl,
    });

    await assert.rejects(
      () => brokenClient.fetchAsignarImprimirOrdenes(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SAE_AUTH_ERROR');
        return true;
      }
    );
  });

  it('recovers when cargar_campos_listado returns HTTP 403 and falls back in keepAlive when session_activa is 403', async () => {
    let camposAttempt = 0;
    const mock = createSaeMock({
      onCampos: () => {
        camposAttempt += 1;
        if (camposAttempt === 1) {
          return jsonResponse(
            { code: 403, message: 'No tiene permisos para acceder al módulo' },
            { status: 403 }
          );
        }
        return null;
      },
    });

    const baseFetch = mock.fetchImpl;
    const wrappedFetch = async (url, opts) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/controlador.php') {
        const bodyStr = typeof opts.body === 'string' ? opts.body : String(opts.body || '');
        const form = new URLSearchParams(bodyStr);
        const params = JSON.parse(form.get('parametros') || '[]');
        if (params[0]?.clase === 'Seguridad' && params[0]?.accion === 'session_activa') {
          return jsonResponse(
            { code: 403, message: 'No tiene permisos para acceder al módulo' },
            { status: 403 }
          );
        }
      }
      return baseFetch(url, opts);
    };

    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: wrappedFetch,
    });

    const res = await client.fetchAsignarImprimirOrdenes();
    assert.equal(res.orders.length, 1);
    assert.equal(camposAttempt, 2);
    assert.equal(mock.calls.filter((c) => c.path === '/').length, 2);

    // keepAlive must not fail when session_activa returns 403; it falls back to cargar_campos_listado
    const ka = await client.keepAlive();
    assert.equal(ka.ok, true);
    assert.equal(ka.fallback, 'cargar_campos_listado');
    assert.equal(camposAttempt, 3);
  });

  it('enriches NOC orders via buscar_id_ordenes_tecnicos sequentially, caches creation hour, and recalculates cached snapshots on query', async () => {
    let clock = Date.UTC(2026, 11, 14, 13, 19, 55); // 09:19:55 Caracas (UTC-4) -> 14m30s after 09:05:25
    const detailCalls = [];

    const mockRows = [
      {
        id_orden: 'ORD_NOC_1',
        nro_orden: 'WM2001',
        nro_contrato: 'WM002001',
        cliente: 'Cliente NOC',
        status_orden: 'CREADA',
        nombre_tipo_orden: 'ORDEN DE RECLAMOS WAVE',
        nombre_det_orden: 'SIN NAVEGACION',
        fecha_orden: '14/12/2026',
        fecha_compromiso: '14/12/2026',
        detalle_orden: 'SOPORTE L1 Y L2 (NOC): Sin servicio',
        nombre_franq: 'WAVE MGTA',
        nombre_ciudad: 'PORLAMAR',
        nombre_sector: 'CENTRO',
        nombre_grupo: 'Soporte nivel 1',
        nombre_razon: '',
        tiempo_atencion: '24 horas',
        tiempo_transcurrido: '0 horas',
        histrech: 'f',
        color: "<i style='color:#A9D86E;'></i>",
      },
      {
        id_orden: 'ORD_NON_NOC',
        nro_orden: 'WM2002',
        nro_contrato: 'WM002002',
        cliente: 'Cliente Operaciones',
        status_orden: 'CREADA',
        nombre_tipo_orden: 'ORDEN DE SERVICIOS',
        nombre_det_orden: 'INSTALACION',
        fecha_orden: '14/12/2026',
        fecha_compromiso: '14/12/2026',
        detalle_orden: 'Instalación estándar',
        nombre_franq: 'WAVE MGTA',
        nombre_ciudad: 'PORLAMAR',
        nombre_sector: 'CENTRO',
        nombre_grupo: 'OPERACIONES',
        nombre_razon: '',
        tiempo_atencion: '24 horas',
        tiempo_transcurrido: '0 horas',
        histrech: 'f',
        color: "<i style='color:#A9D86E;'></i>",
      },
      {
        id_orden: 'ORD_NOC_FAIL',
        nro_orden: 'WM2003',
        nro_contrato: 'WM002003',
        cliente: 'Cliente Fallback',
        status_orden: 'CREADA',
        nombre_tipo_orden: 'ORDEN DE RECLAMOS WAVE',
        nombre_det_orden: 'LOS',
        fecha_orden: '14/12/2026',
        fecha_compromiso: '14/12/2026',
        detalle_orden: 'Caso NOC sin hora',
        nombre_franq: 'WAVE MGTA',
        nombre_ciudad: 'PORLAMAR',
        nombre_sector: 'CENTRO',
        nombre_grupo: 'Revisiones NOC',
        nombre_razon: '',
        tiempo_atencion: '24 horas',
        tiempo_transcurrido: '2 horas',
        histrech: 'f',
        color: "<i style='color:#FF6C60;'></i>",
      },
    ];

    const mock = createSaeMock({ rows: mockRows });
    const baseFetch = mock.fetchImpl;
    const wrappedFetch = async (url, opts) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/controlador.php') {
        const form = new URLSearchParams(typeof opts.body === 'string' ? opts.body : '');
        const params = JSON.parse(form.get('parametros') || '[]');
        if (
          params[0]?.clase === 'ordenes_tecnicos' &&
          params[0]?.accion === 'buscar_id_ordenes_tecnicos'
        ) {
          const idOrden = params[0]?.datos?.id_orden;
          detailCalls.push(idOrden);
          if (idOrden === 'ORD_NOC_1') {
            return jsonResponse({
              success: true,
              retorno: [{ id_orden: 'ORD_NOC_1', fecha_orden: '2026-12-14', hora_emi: '09:05:25' }],
            });
          }
          return jsonResponse({ success: false, error: 'Not found' }, { status: 500 });
        }
      }
      return baseFetch(url, opts);
    };

    const client = createSaePlusClient({
      baseUrl: 'https://fibextelecom.saeplus.com',
      empresa: 'wave',
      user: 'demo_user',
      password: 'DemoPassword123',
      fetchImpl: wrappedFetch,
      now: () => clock,
      cacheTtlMs: 45_000,
    });

    // 1. Fresh fetch enriches ONLY NOC orders (never ORD_NON_NOC) and computes exact minutes (14 min)
    const first = await client.fetchAsignarImprimirOrdenes();
    assert.deepEqual(detailCalls, ['ORD_NOC_1', 'ORD_NOC_FAIL']);
    assert.equal(first.fromCache, false);
    assert.equal(first.queriedAt, new Date(clock).toISOString());

    const noc1 = first.orders.find((o) => o.idOrden === 'ORD_NOC_1');
    const nonNoc = first.orders.find((o) => o.idOrden === 'ORD_NON_NOC');
    const nocFail = first.orders.find((o) => o.idOrden === 'ORD_NOC_FAIL');
    assert.equal(noc1.horaOrden, '09:05:25');
    assert.equal(noc1.createdAt, '2026-12-14T13:05:25.000Z');
    assert.equal(noc1.tiempoTranscurrido, '14 min');
    assert.equal(noc1.sla, 'ok');
    assert.equal(nonNoc.horaOrden, '');
    assert.equal(nocFail.tiempoTranscurrido, '120 min');

    // 2. Cache hit 30 seconds later (09:20:25 -> 15 min) recalculates elapsed time and SLA to Vencida
    clock += 30_000;
    const cached = await client.fetchAsignarImprimirOrdenes();
    assert.equal(cached.fromCache, true);
    assert.equal(cached.queriedAt, new Date(clock).toISOString());
    assert.notEqual(cached.queriedAt, cached.fetchedAt);
    const cachedNoc1 = cached.orders.find((o) => o.idOrden === 'ORD_NOC_1');
    assert.equal(cachedNoc1.tiempoTranscurrido, '15 min');
    assert.equal(cachedNoc1.sla, 'danger');
    assert.equal(cachedNoc1.slaLabel, 'Vencida');
    assert.equal(detailCalls.length, 2);

    // 3. Force refresh reuses cached creation timestamp for ORD_NOC_1 without calling buscar_id_ordenes_tecnicos again
    clock += 60_000;
    const forced = await client.fetchAsignarImprimirOrdenes({ forceRefresh: true });
    assert.equal(forced.fromCache, false);
    assert.equal(forced.orders.find((o) => o.idOrden === 'ORD_NOC_1').tiempoTranscurrido, '16 min');
    assert.deepEqual(detailCalls, ['ORD_NOC_1', 'ORD_NOC_FAIL', 'ORD_NOC_FAIL']);
  });
});
