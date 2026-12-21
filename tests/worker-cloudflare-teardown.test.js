import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../worker/errors.js';
import {
  getCloudflareTeardownConfig,
  createCloudflareTeardownClient,
} from '../worker/cloudflareTeardownClient.js';

const TEST_API_TOKEN = 'cf-super-secret-api-token-12345';
const TEST_ACCOUNT_ID = 'acct-99887766';
const TEST_WORKER_NAME = 'registro-noc-custom';

function makeHeaders(entries = {}) {
  const map = new Map();
  for (const [k, v] of Object.entries(entries)) {
    map.set(k.toLowerCase(), String(v));
  }
  return {
    get(name) {
      return map.get(String(name).toLowerCase()) ?? null;
    },
  };
}

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ 'content-type': 'application/json; charset=utf-8', ...headers }),
    text: async () => text,
    json: async () => payload,
  };
}

function textResponse(body, { status = 200, contentType = 'text/plain; charset=utf-8', headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders({ 'content-type': contentType, ...headers }),
    text: async () => body,
    json: async () => {
      throw new SyntaxError('Unexpected token in JSON');
    },
  };
}

function makeBaseEnv(overrides = {}) {
  return {
    CLOUDFLARE_API_TOKEN: TEST_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: TEST_ACCOUNT_ID,
    ...overrides,
  };
}

describe('worker/cloudflareTeardownClient', () => {
  it('resolves getCloudflareTeardownConfig with missing fields, default workerName, and custom workerName', () => {
    const emptyCfg = getCloudflareTeardownConfig({});
    assert.deepEqual(emptyCfg, {
      configured: false,
      apiToken: '',
      accountId: '',
      workerName: 'registro-noc',
      missing: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
    });

    const partialCfg = getCloudflareTeardownConfig({
      CLOUDFLARE_API_TOKEN: `  ${TEST_API_TOKEN}  `,
      CLOUDFLARE_ACCOUNT_ID: '   ',
      CLOUDFLARE_WORKER_NAME: '   ',
    });
    assert.deepEqual(partialCfg, {
      configured: false,
      apiToken: TEST_API_TOKEN,
      accountId: '',
      workerName: 'registro-noc',
      missing: ['CLOUDFLARE_ACCOUNT_ID'],
    });

    const tokenMissingCfg = getCloudflareTeardownConfig({
      CLOUDFLARE_ACCOUNT_ID: ` ${TEST_ACCOUNT_ID} `,
    });
    assert.deepEqual(tokenMissingCfg, {
      configured: false,
      apiToken: '',
      accountId: TEST_ACCOUNT_ID,
      workerName: 'registro-noc',
      missing: ['CLOUDFLARE_API_TOKEN'],
    });

    const completeCfg = getCloudflareTeardownConfig(
      makeBaseEnv({
        CLOUDFLARE_API_TOKEN: `  ${TEST_API_TOKEN}  `,
        CLOUDFLARE_ACCOUNT_ID: `  ${TEST_ACCOUNT_ID}  `,
        CLOUDFLARE_WORKER_NAME: `  ${TEST_WORKER_NAME}  `,
      }),
    );
    assert.deepEqual(completeCfg, {
      configured: true,
      apiToken: TEST_API_TOKEN,
      accountId: TEST_ACCOUNT_ID,
      workerName: TEST_WORKER_NAME,
      missing: [],
    });
  });

  it('throws 503 CLOUDFLARE_NOT_CONFIGURED before making network calls when credentials are missing', async () => {
    let calls = 0;
    const client = createCloudflareTeardownClient(
      { CLOUDFLARE_API_TOKEN: TEST_API_TOKEN },
      {
        fetchImpl: async () => {
          calls += 1;
          return jsonResponse({ success: true });
        },
      },
    );

    await assert.rejects(
      () => client.verifyWorkerAccess(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 503);
        assert.equal(err.code, 'CLOUDFLARE_NOT_CONFIGURED');
        assert.deepEqual(err.details.missing, ['CLOUDFLARE_ACCOUNT_ID']);
        assert.ok(!err.message.includes(TEST_API_TOKEN));
        return true;
      },
    );

    await assert.rejects(
      () => client.deleteDeployedWorker(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 503);
        assert.equal(err.code, 'CLOUDFLARE_NOT_CONFIGURED');
        assert.deepEqual(err.details.missing, ['CLOUDFLARE_ACCOUNT_ID']);
        assert.ok(!err.message.includes(TEST_API_TOKEN));
        return true;
      },
    );

    assert.equal(calls, 0);
  });

  it('calls exact URLs and Authorization Bearer headers for verifyWorkerAccess (GET) and deleteDeployedWorker (DELETE ?force=true)', async () => {
    const requests = [];
    const expectedBaseUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent('acct/1 2')}/workers/scripts/${encodeURIComponent('worker/custom')}`;

    const client = createCloudflareTeardownClient(
      {
        CLOUDFLARE_API_TOKEN: TEST_API_TOKEN,
        CLOUDFLARE_ACCOUNT_ID: 'acct/1 2',
        CLOUDFLARE_WORKER_NAME: 'worker/custom',
      },
      {
        fetchImpl: async (url, opts = {}) => {
          const method = String(opts.method || 'GET').toUpperCase();
          requests.push({ url: String(url), method, headers: opts.headers });

          if (method === 'GET') {
            return textResponse('export default { fetch() { return new Response("ok"); } };', {
              status: 200,
              contentType: 'application/javascript',
            });
          }
          if (method === 'DELETE') {
            return jsonResponse({ success: true, errors: [], messages: [], result: null });
          }
          throw new Error(`Unexpected method: ${method}`);
        },
      },
    );

    const accessResult = await client.verifyWorkerAccess();
    assert.deepEqual(accessResult, {
      accessible: true,
      workerName: 'worker/custom',
      accountId: 'acct/1 2',
    });

    const deleteResult = await client.deleteDeployedWorker();
    assert.deepEqual(deleteResult, {
      deleted: true,
      workerName: 'worker/custom',
      accountId: 'acct/1 2',
    });

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'GET');
    assert.equal(requests[0].url, expectedBaseUrl);
    assert.equal(requests[0].headers.Authorization, `Bearer ${TEST_API_TOKEN}`);

    assert.equal(requests[1].method, 'DELETE');
    assert.equal(requests[1].url, `${expectedBaseUrl}?force=true`);
    assert.equal(requests[1].headers.Authorization, `Bearer ${TEST_API_TOKEN}`);

    assert.ok(!JSON.stringify(accessResult).includes(TEST_API_TOKEN));
    assert.ok(!JSON.stringify(deleteResult).includes(TEST_API_TOKEN));
  });

  it('rejects verifyWorkerAccess with 502 CLOUDFLARE_API_ERROR on 403/500, success: false, HTML non-JSON, or network error without leaking apiToken', async () => {
    // 403 with JSON errors[0].message containing apiToken -> sanitized & redacted
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          jsonResponse(
            {
              success: false,
              errors: [
                {
                  code: 10000,
                  message: `Invalid token ${TEST_API_TOKEN}\nfor account ${TEST_ACCOUNT_ID}`,
                },
              ],
            },
            { status: 403 },
          ),
      });

      await assert.rejects(
        () => client.verifyWorkerAccess(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          assert.ok(!/[\r\n]/.test(err.message));
          assert.match(err.message, /Invalid token/);
          return true;
        },
      );
    }

    // 500 with HTML non-JSON
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          textResponse('<html><body>500 Internal Server Error</body></html>', {
            status: 500,
            contentType: 'text/html; charset=utf-8',
          }),
      });

      await assert.rejects(
        () => client.verifyWorkerAccess(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // 200 with JSON success: false
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          jsonResponse(
            {
              success: false,
              errors: [{ code: 10007, message: 'Script not found' }],
            },
            { status: 200 },
          ),
      });

      await assert.rejects(
        () => client.verifyWorkerAccess(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.match(err.message, /Script not found/);
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // 200 with HTML non-JSON
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          textResponse('<html><body>Challenge</body></html>', {
            status: 200,
            contentType: 'text/html; charset=utf-8',
          }),
      });

      await assert.rejects(
        () => client.verifyWorkerAccess(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // Network error containing apiToken in thrown Error message
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () => {
          throw new Error(`ECONNREFUSED Bearer ${TEST_API_TOKEN}`);
        },
      });

      await assert.rejects(
        () => client.verifyWorkerAccess(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }
  });

  it('rejects deleteDeployedWorker with 502 CLOUDFLARE_API_ERROR on 403/500, success: false, HTML/empty body, or network error without leaking apiToken', async () => {
    // 403 JSON with apiToken inside error message
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          jsonResponse(
            {
              success: false,
              errors: [{ code: 9109, message: `Unauthorized access using ${TEST_API_TOKEN}` }],
            },
            { status: 403 },
          ),
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          assert.match(err.message, /Unauthorized access/);
          return true;
        },
      );
    }

    // 500 error
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          jsonResponse({ success: false, errors: [{ message: 'Internal failure' }] }, { status: 500 }),
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // 200 with success: false
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          jsonResponse({ success: false, errors: [{ message: 'Delete blocked' }] }, { status: 200 }),
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.match(err.message, /Delete blocked/);
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // 200 with HTML non-JSON
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () =>
          textResponse('<html><body>Bad Gateway</body></html>', {
            status: 200,
            contentType: 'text/html; charset=utf-8',
          }),
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // 200 with empty body
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () => textResponse('', { status: 200 }),
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }

    // Network error
    {
      const client = createCloudflareTeardownClient(makeBaseEnv(), {
        fetchImpl: async () => {
          throw new Error(`Socket hang up ${TEST_API_TOKEN}`);
        },
      });

      await assert.rejects(
        () => client.deleteDeployedWorker(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'CLOUDFLARE_API_ERROR');
          assert.ok(!err.message.includes(TEST_API_TOKEN));
          return true;
        },
      );
    }
  });
});
