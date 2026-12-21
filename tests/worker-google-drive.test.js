import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HttpError } from '../worker/errors.js';
import {
  DRIVE_MULTIPART_MAX_BYTES,
  DEFAULT_GOOGLE_DRIVE_TARGET_EMAIL,
  DEFAULT_GOOGLE_DRIVE_ROOT_FOLDER_NAME,
  getGoogleDriveConfig,
  createGoogleDriveClient,
} from '../worker/googleDriveClient.js';

const TEST_CLIENT_ID = 'client-id-123';
const TEST_CLIENT_SECRET = 'super-secret-client-value';
const TEST_REFRESH_TOKEN = 'super-secret-refresh-token';
const TEST_ACCESS_TOKEN = 'super-secret-access-token';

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

function emptyResponse({ status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders(headers),
    text: async () => '',
    json: async () => {
      throw new SyntaxError('Empty body');
    },
  };
}

function md5Hex(bytes) {
  return createHash('md5').update(bytes).digest('hex');
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function indexOfSubarray(haystack, needle, fromIndex = 0) {
  outer: for (let i = fromIndex; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function extractMultipartParts(bodyBytes, contentTypeHeader) {
  const match = String(contentTypeHeader).match(/boundary=([^\s;]+)/i);
  assert.ok(match, `Expected boundary in Content-Type: ${contentTypeHeader}`);
  const boundary = match[1];
  const enc = new TextEncoder();
  const delim = enc.encode(`--${boundary}`);
  const crlfcrlf = enc.encode('\r\n\r\n');

  const firstIdx = indexOfSubarray(bodyBytes, delim, 0);
  assert.ok(firstIdx !== -1, 'First boundary not found');

  const metaHeaderStart = firstIdx + delim.length + 2; // skip \r\n
  const metaHeaderEnd = indexOfSubarray(bodyBytes, crlfcrlf, metaHeaderStart);
  assert.ok(metaHeaderEnd !== -1, 'Metadata headers end not found');

  const secondIdx = indexOfSubarray(bodyBytes, delim, metaHeaderEnd + 4);
  assert.ok(secondIdx !== -1, 'Second boundary not found');

  const metaJsonBytes = bodyBytes.subarray(metaHeaderEnd + 4, secondIdx - 2); // strip trailing \r\n
  const metadata = JSON.parse(new TextDecoder().decode(metaJsonBytes));

  const fileHeaderStart = secondIdx + delim.length + 2;
  const fileHeaderEnd = indexOfSubarray(bodyBytes, crlfcrlf, fileHeaderStart);
  assert.ok(fileHeaderEnd !== -1, 'File part headers end not found');

  const closingBoundary = enc.encode(`\r\n--${boundary}--`);
  const endIdx = indexOfSubarray(bodyBytes, closingBoundary, fileHeaderEnd + 4);
  assert.ok(endIdx !== -1, 'Closing boundary not found');

  const fileBytes = bodyBytes.subarray(fileHeaderEnd + 4, endIdx);
  return { metadata, fileBytes };
}

function makeBaseEnv(overrides = {}) {
  return {
    GOOGLE_DRIVE_CLIENT_ID: TEST_CLIENT_ID,
    GOOGLE_DRIVE_CLIENT_SECRET: TEST_CLIENT_SECRET,
    GOOGLE_DRIVE_REFRESH_TOKEN: TEST_REFRESH_TOKEN,
    ...overrides,
  };
}

describe('worker/googleDriveClient', () => {
  it('exports expected constants and resolves config with optional GOOGLE_DRIVE_FOLDER_ID', () => {
    assert.equal(DRIVE_MULTIPART_MAX_BYTES, 4 * 1024 * 1024);
    assert.equal(DEFAULT_GOOGLE_DRIVE_TARGET_EMAIL, 'indriagodiego6@gmail.com');
    assert.equal(DEFAULT_GOOGLE_DRIVE_ROOT_FOLDER_NAME, 'Respaldos Registro-NOC');

    const emptyCfg = getGoogleDriveConfig({});
    assert.equal(emptyCfg.configured, false);
    assert.deepEqual(emptyCfg.missing, [
      'GOOGLE_DRIVE_CLIENT_ID',
      'GOOGLE_DRIVE_CLIENT_SECRET',
      'GOOGLE_DRIVE_REFRESH_TOKEN',
    ]);
    assert.equal(emptyCfg.folderId, '');
    assert.equal(emptyCfg.targetEmail, 'indriagodiego6@gmail.com');
    assert.equal(emptyCfg.rootFolderName, 'Respaldos Registro-NOC');

    const partialCfg = getGoogleDriveConfig({
      GOOGLE_DRIVE_CLIENT_ID: '  cid  ',
      GOOGLE_DRIVE_CLIENT_SECRET: '   ',
    });
    assert.equal(partialCfg.configured, false);
    assert.deepEqual(partialCfg.missing, [
      'GOOGLE_DRIVE_CLIENT_SECRET',
      'GOOGLE_DRIVE_REFRESH_TOKEN',
    ]);

    const fullWithoutFolder = getGoogleDriveConfig(makeBaseEnv({
      GOOGLE_DRIVE_TARGET_EMAIL: '  custom@example.com  ',
      GOOGLE_DRIVE_ROOT_FOLDER_NAME: '  Mis Respaldos  ',
    }));
    assert.equal(fullWithoutFolder.configured, true);
    assert.deepEqual(fullWithoutFolder.missing, []);
    assert.equal(fullWithoutFolder.folderId, '');
    assert.equal(fullWithoutFolder.targetEmail, 'custom@example.com');
    assert.equal(fullWithoutFolder.rootFolderName, 'Mis Respaldos');
  });

  it('throws 503 DRIVE_NOT_CONFIGURED before making any network calls', async () => {
    let calls = 0;
    const client = createGoogleDriveClient({}, {
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse({});
      },
    });

    await assert.rejects(
      () => client.uploadAndVerifyBackupBundle({ folderName: 'backup-1', files: [] }),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 503);
        assert.equal(err.code, 'DRIVE_NOT_CONFIGURED');
        assert.deepEqual(err.details.missing, [
          'GOOGLE_DRIVE_CLIENT_ID',
          'GOOGLE_DRIVE_CLIENT_SECRET',
          'GOOGLE_DRIVE_REFRESH_TOKEN',
        ]);
        return true;
      },
    );
    assert.equal(calls, 0);
  });

  it('rejects with 502 DRIVE_ACCOUNT_MISMATCH before creating folders or uploading files', async () => {
    const requests = [];
    const client = createGoogleDriveClient(makeBaseEnv(), {
      fetchImpl: async (url, opts = {}) => {
        requests.push({ url: String(url), method: String(opts.method || 'GET').toUpperCase() });
        if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
          return jsonResponse({ access_token: TEST_ACCESS_TOKEN, token_type: 'Bearer' });
        }
        if (String(url).startsWith('https://www.googleapis.com/drive/v3/about')) {
          return jsonResponse({
            user: {
              emailAddress: 'otra@gmail.com',
              displayName: 'Otra Cuenta',
            },
          });
        }
        throw new Error(`Unexpected call after mismatch check: ${opts.method} ${url}`);
      },
    });

    await assert.rejects(
      () =>
        client.uploadAndVerifyBackupBundle({
          folderName: 'noc-backup-2026-12-20',
          files: [{ name: 'test.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('hola') }],
        }),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'DRIVE_ACCOUNT_MISMATCH');
        assert.match(err.message, /otra@gmail\.com/);
        assert.match(err.message, /indriagodiego6@gmail\.com/);
        assert.ok(!err.message.includes(TEST_CLIENT_SECRET));
        assert.ok(!err.message.includes(TEST_REFRESH_TOKEN));
        assert.ok(!err.message.includes(TEST_ACCESS_TOKEN));
        return true;
      },
    );

    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[1].method, 'GET');
  });

  it('searches and creates root folder Respaldos Registro-NOC when GOOGLE_DRIVE_FOLDER_ID is empty, and reuses existing one', async () => {
    // Case 1: folder does not exist -> creates root folder and escapes query quotes/backslashes
    {
      const calls = [];
      let createdFolders = [];
      const client = createGoogleDriveClient(
        makeBaseEnv({ GOOGLE_DRIVE_ROOT_FOLDER_NAME: "Respaldos 'NOC' \\ Prod" }),
        {
          fetchImpl: async (url, opts = {}) => {
            const urlStr = String(url);
            const method = String(opts.method || 'GET').toUpperCase();
            calls.push({ url: urlStr, method, opts });

            if (urlStr === 'https://oauth2.googleapis.com/token') {
              return jsonResponse({ access_token: TEST_ACCESS_TOKEN });
            }
            if (urlStr.startsWith('https://www.googleapis.com/drive/v3/about')) {
              return jsonResponse({ user: { emailAddress: 'IndriagoDiego6@gmail.com', displayName: 'Diego' } });
            }
            if (method === 'GET' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
              const parsed = new URL(urlStr);
              const q = parsed.searchParams.get('q');
              assert.ok(q.includes("name = 'Respaldos \\'NOC\\' \\\\ Prod'"), `Unexpected q: ${q}`);
              assert.ok(q.includes("mimeType = 'application/vnd.google-apps.folder'"));
              assert.ok(q.includes("'root' in parents"));
              assert.ok(q.includes('trashed = false'));
              return jsonResponse({ files: [] });
            }
            if (method === 'POST' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
              const body = JSON.parse(opts.body);
              createdFolders.push(body);
              if (createdFolders.length === 1) {
                assert.deepEqual(body.parents, ['root']);
                return jsonResponse({ id: 'root-folder-new', name: body.name, webViewLink: 'https://drive.google.com/drive/folders/root-folder-new' });
              }
              assert.deepEqual(body.parents, ['root-folder-new']);
              return jsonResponse({ id: 'backup-folder-1', name: body.name, webViewLink: 'https://drive.google.com/drive/folders/backup-folder-1' });
            }
            throw new Error(`Unexpected request: ${method} ${urlStr}`);
          },
        },
      );

      const result = await client.uploadAndVerifyBackupBundle({
        folderName: 'backup-2026',
        files: [],
      });
      assert.equal(createdFolders.length, 2);
      assert.equal(result.folderId, 'backup-folder-1');
      assert.equal(result.accountEmail, 'IndriagoDiego6@gmail.com');
      assert.equal(result.targetEmail, 'indriagodiego6@gmail.com');
    }

    // Case 2: folder already exists -> reuses existing root folder without creating a new root folder
    {
      const createdFolders = [];
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async (url, opts = {}) => {
          const urlStr = String(url);
          const method = String(opts.method || 'GET').toUpperCase();
          if (urlStr === 'https://oauth2.googleapis.com/token') {
            return jsonResponse({ access_token: TEST_ACCESS_TOKEN });
          }
          if (urlStr.startsWith('https://www.googleapis.com/drive/v3/about')) {
            return jsonResponse({ user: { emailAddress: 'indriagodiego6@gmail.com', displayName: 'Diego' } });
          }
          if (method === 'GET' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
            const parsed = new URL(urlStr);
            const q = parsed.searchParams.get('q');
            assert.ok(q.includes("name = 'Respaldos Registro-NOC'"));
            return jsonResponse({ files: [{ id: 'existing-root-99', name: 'Respaldos Registro-NOC' }] });
          }
          if (method === 'POST' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
            const body = JSON.parse(opts.body);
            createdFolders.push(body);
            assert.deepEqual(body.parents, ['existing-root-99']);
            return jsonResponse({ id: 'backup-folder-2', name: body.name, webViewLink: '' });
          }
          throw new Error(`Unexpected request: ${method} ${urlStr}`);
        },
      });

      const result = await client.uploadAndVerifyBackupBundle({
        folderName: 'backup-existing',
        files: [],
      });
      assert.equal(createdFolders.length, 1);
      assert.equal(result.folderId, 'backup-folder-2');
      assert.equal(result.folderUrl, 'https://drive.google.com/drive/folders/backup-folder-2');
    }
  });

  it('uploads multipart (preserving raw non-UTF8 bytes) and resumable (> multipartMaxBytes) with explicit folderId and verifies MD5/size', async () => {
    const smallBinary = new Uint8Array([0xff, 0x00, 0x80, 0xfe, 0x01, 0x7f, 0xc3, 0x28]);
    const largeBinary = new Uint8Array(25);
    for (let i = 0; i < largeBinary.length; i += 1) {
      largeBinary[i] = (i * 17 + 0x80) & 0xff;
    }

    const storedFiles = new Map();
    const calls = [];

    const client = createGoogleDriveClient(
      makeBaseEnv({ GOOGLE_DRIVE_FOLDER_ID: 'explicit-parent-folder' }),
      {
        multipartMaxBytes: 16,
        fetchImpl: async (url, opts = {}) => {
          const urlStr = String(url);
          const method = String(opts.method || 'GET').toUpperCase();
          calls.push({ url: urlStr, method });

          if (urlStr === 'https://oauth2.googleapis.com/token') {
            const form = new URLSearchParams(String(opts.body));
            assert.equal(form.get('grant_type'), 'refresh_token');
            assert.equal(form.get('client_id'), TEST_CLIENT_ID);
            assert.equal(form.get('client_secret'), TEST_CLIENT_SECRET);
            assert.equal(form.get('refresh_token'), TEST_REFRESH_TOKEN);
            return jsonResponse({ access_token: TEST_ACCESS_TOKEN });
          }

          if (urlStr.startsWith('https://www.googleapis.com/drive/v3/about')) {
            assert.equal(opts.headers.Authorization, `Bearer ${TEST_ACCESS_TOKEN}`);
            return jsonResponse({ user: { emailAddress: 'indriagodiego6@gmail.com', displayName: 'Diego' } });
          }

          if (method === 'POST' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
            const meta = JSON.parse(opts.body);
            assert.equal(meta.name, 'noc-backup-bundle');
            assert.equal(meta.mimeType, 'application/vnd.google-apps.folder');
            assert.deepEqual(meta.parents, ['explicit-parent-folder']);
            return jsonResponse({
              id: 'bundle-folder-77',
              name: meta.name,
              webViewLink: 'https://drive.google.com/drive/folders/bundle-folder-77',
            });
          }

          if (method === 'POST' && urlStr.includes('uploadType=multipart')) {
            assert.ok(opts.body instanceof Uint8Array, 'Multipart body must be Uint8Array');
            const { metadata, fileBytes } = extractMultipartParts(opts.body, opts.headers['Content-Type']);
            assert.equal(metadata.name, 'small.zip');
            assert.equal(metadata.mimeType, 'application/zip');
            assert.deepEqual(metadata.parents, ['bundle-folder-77']);
            assert.deepEqual(Array.from(fileBytes), Array.from(smallBinary));

            const fileId = 'file-small-1';
            const record = {
              id: fileId,
              name: metadata.name,
              size: String(fileBytes.byteLength),
              md5Checksum: md5Hex(fileBytes),
              trashed: false,
              webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
            };
            storedFiles.set(fileId, record);
            return jsonResponse(record);
          }

          if (method === 'POST' && urlStr.includes('uploadType=resumable')) {
            const meta = JSON.parse(opts.body);
            assert.equal(meta.name, 'large.bin');
            assert.deepEqual(meta.parents, ['bundle-folder-77']);
            assert.equal(opts.headers['X-Upload-Content-Type'], 'application/octet-stream');
            assert.equal(opts.headers['X-Upload-Content-Length'], String(largeBinary.byteLength));
            return emptyResponse({
              status: 200,
              headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc-123' },
            });
          }

          if (method === 'PUT' && urlStr === 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc-123') {
            assert.ok(opts.body instanceof Uint8Array, 'Resumable PUT body must be Uint8Array');
            assert.equal(opts.headers['Content-Type'], 'application/octet-stream');
            assert.equal(opts.headers['Content-Length'], String(largeBinary.byteLength));
            assert.deepEqual(Array.from(opts.body), Array.from(largeBinary));

            const fileId = 'file-large-2';
            const record = {
              id: fileId,
              name: 'large.bin',
              size: String(opts.body.byteLength),
              md5Checksum: md5Hex(opts.body),
              trashed: false,
              webViewLink: `https://drive.google.com/file/d/${fileId}/view`,
            };
            storedFiles.set(fileId, record);
            return jsonResponse(record);
          }

          if (method === 'GET' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files/')) {
            const idPart = urlStr.split('/files/')[1].split('?')[0];
            const record = storedFiles.get(decodeURIComponent(idPart));
            assert.ok(record, `Unexpected verify fileId: ${idPart}`);
            return jsonResponse(record);
          }

          throw new Error(`Unexpected fetch: ${method} ${urlStr}`);
        },
      },
    );

    const bundle = await client.uploadAndVerifyBackupBundle({
      folderName: 'noc-backup-bundle',
      files: [
        { name: 'small.zip', mimeType: 'application/zip', bytes: smallBinary },
        { name: 'large.bin', mimeType: 'application/octet-stream', bytes: largeBinary },
      ],
    });

    assert.equal(bundle.targetEmail, 'indriagodiego6@gmail.com');
    assert.equal(bundle.accountEmail, 'indriagodiego6@gmail.com');
    assert.equal(bundle.folderId, 'bundle-folder-77');
    assert.equal(bundle.folderName, 'noc-backup-bundle');
    assert.equal(bundle.folderUrl, 'https://drive.google.com/drive/folders/bundle-folder-77');
    assert.equal(bundle.files.length, 2);

    assert.deepEqual(bundle.files[0], {
      id: 'file-small-1',
      name: 'small.zip',
      size: smallBinary.byteLength,
      md5: md5Hex(smallBinary),
      sha256: sha256Hex(smallBinary),
      webViewLink: 'https://drive.google.com/file/d/file-small-1/view',
    });

    assert.deepEqual(bundle.files[1], {
      id: 'file-large-2',
      name: 'large.bin',
      size: largeBinary.byteLength,
      md5: md5Hex(largeBinary),
      sha256: sha256Hex(largeBinary),
      webViewLink: 'https://drive.google.com/file/d/file-large-2/view',
    });

    const serialized = JSON.stringify(bundle);
    assert.ok(!serialized.includes(TEST_CLIENT_SECRET));
    assert.ok(!serialized.includes(TEST_REFRESH_TOKEN));
    assert.ok(!serialized.includes(TEST_ACCESS_TOKEN));
  });

  it('rejects with 502 DRIVE_VERIFICATION_FAILED when Drive returns wrong MD5, wrong size, or trashed=true', async () => {
    const payload = new TextEncoder().encode('backup-content');
    const correctMd5 = md5Hex(payload);

    for (const badMeta of [
      { id: 'f1', name: 'a.sql', size: String(payload.byteLength), md5Checksum: '00000000000000000000000000000000', trashed: false },
      { id: 'f1', name: 'a.sql', size: String(payload.byteLength), md5Checksum: correctMd5, trashed: true },
      { id: 'f1', name: 'a.sql', size: String(payload.byteLength + 1), md5Checksum: correctMd5, trashed: false },
    ]) {
      const client = createGoogleDriveClient(
        makeBaseEnv({ GOOGLE_DRIVE_FOLDER_ID: 'folder-ok' }),
        {
          fetchImpl: async (url, opts = {}) => {
            const urlStr = String(url);
            const method = String(opts.method || 'GET').toUpperCase();
            if (urlStr === 'https://oauth2.googleapis.com/token') {
              return jsonResponse({ access_token: TEST_ACCESS_TOKEN });
            }
            if (urlStr.startsWith('https://www.googleapis.com/drive/v3/about')) {
              return jsonResponse({ user: { emailAddress: 'indriagodiego6@gmail.com', displayName: 'Diego' } });
            }
            if (method === 'POST' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files?')) {
              return jsonResponse({ id: 'sub-1', name: 'b1', webViewLink: '' });
            }
            if (method === 'POST' && urlStr.includes('uploadType=multipart')) {
              return jsonResponse({ id: 'f1', name: 'a.sql', size: String(payload.byteLength), md5Checksum: correctMd5, webViewLink: '' });
            }
            if (method === 'GET' && urlStr.startsWith('https://www.googleapis.com/drive/v3/files/f1')) {
              return jsonResponse(badMeta);
            }
            throw new Error(`Unexpected: ${method} ${urlStr}`);
          },
        },
      );

      await assert.rejects(
        () =>
          client.uploadAndVerifyBackupBundle({
            folderName: 'b1',
            files: [{ name: 'a.sql', mimeType: 'application/sql', bytes: payload }],
          }),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'DRIVE_VERIFICATION_FAILED');
          return true;
        },
      );
    }
  });

  it('throws 502 DRIVE_AUTH_FAILED without leaking secrets when OAuth token exchange fails or misses access_token', async () => {
    const client = createGoogleDriveClient(makeBaseEnv(), {
      fetchImpl: async () =>
        jsonResponse(
          { error: 'invalid_grant', error_description: `Token ${TEST_REFRESH_TOKEN} expired for ${TEST_CLIENT_SECRET}` },
          { status: 400 },
        ),
    });

    await assert.rejects(
      () => client.exchangeRefreshToken(),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'DRIVE_AUTH_FAILED');
        assert.ok(!err.message.includes(TEST_CLIENT_SECRET));
        assert.ok(!err.message.includes(TEST_REFRESH_TOKEN));
        return true;
      },
    );
  });

  it('throws 502 DRIVE_UPLOAD_FAILED when resumable upload init omits Location header', async () => {
    const client = createGoogleDriveClient(makeBaseEnv(), {
      multipartMaxBytes: 4,
      fetchImpl: async (url) => {
        if (String(url).includes('uploadType=resumable')) {
          return emptyResponse({ status: 200, headers: {} });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    await assert.rejects(
      () =>
        client.uploadFile(
          { name: 'big.bin', mimeType: 'application/octet-stream', bytes: new Uint8Array([1, 2, 3, 4, 5]), parentId: 'p1' },
          TEST_ACCESS_TOKEN,
        ),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'DRIVE_UPLOAD_FAILED');
        assert.ok(!err.message.includes(TEST_ACCESS_TOKEN));
        return true;
      },
    );
  });

  it('rejects resumable Location with non-HTTPS or non-googleapis host without sending PUT payload', async () => {
    for (const badLocation of [
      'http://www.googleapis.com/upload/drive/v3/files?upload_id=insecure',
      'https://evil.example.com/upload',
      'https://googleapis.com.evil.com/upload',
      'not-a-valid-url',
    ]) {
      let putCalled = false;
      const client = createGoogleDriveClient(makeBaseEnv(), {
        multipartMaxBytes: 4,
        fetchImpl: async (url, opts = {}) => {
          const method = String(opts.method || 'GET').toUpperCase();
          if (method === 'POST' && String(url).includes('uploadType=resumable')) {
            return emptyResponse({ status: 200, headers: { Location: badLocation } });
          }
          if (method === 'PUT') {
            putCalled = true;
          }
          throw new Error(`Unexpected request: ${method} ${url}`);
        },
      });

      await assert.rejects(
        () =>
          client.uploadFile(
            { name: 'big.bin', mimeType: 'application/octet-stream', bytes: new Uint8Array([1, 2, 3, 4, 5]), parentId: 'p1' },
            TEST_ACCESS_TOKEN,
          ),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'DRIVE_UPLOAD_FAILED');
          return true;
        },
      );
      assert.equal(putCalled, false, `PUT should not be called for ${badLocation}`);
    }
  });

  it('rejects verifyFile when md5Checksum is missing or size is non-numeric/boolean even for 0-byte files', async () => {
    const emptyMd5 = md5Hex(new Uint8Array(0));

    for (const [expectedSize, expectedMd5, meta] of [
      [5, 'd41d8cd98f00b204e9800998ecf8427e', { id: 'f1', name: 'a.bin', size: '5', trashed: false }],
      [0, emptyMd5, { id: 'f1', name: 'empty.bin', size: false, md5Checksum: emptyMd5, trashed: false }],
      [0, emptyMd5, { id: 'f1', name: 'empty.bin', size: null, md5Checksum: emptyMd5, trashed: false }],
      [0, emptyMd5, { id: 'f1', name: 'empty.bin', size: '   ', md5Checksum: emptyMd5, trashed: false }],
    ]) {
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async () => jsonResponse(meta),
      });

      await assert.rejects(
        () => client.verifyFile({ fileId: 'f1', expectedSize, expectedMd5 }, TEST_ACCESS_TOKEN),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'DRIVE_VERIFICATION_FAILED');
          return true;
        },
      );
    }
  });

  it('handles HTML non-JSON responses, unsanitized OAuth error strings, and about missing emailAddress', async () => {
    const htmlResponse = (html, status = 502) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: makeHeaders({ 'content-type': 'text/html; charset=utf-8' }),
      text: async () => html,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });

    // HTML response on OAuth token endpoint -> DRIVE_AUTH_FAILED
    {
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async () => htmlResponse('<html><body>502 Bad Gateway</body></html>', 502),
      });
      await assert.rejects(
        () => client.exchangeRefreshToken(),
        (err) => err instanceof HttpError && err.status === 502 && err.code === 'DRIVE_AUTH_FAILED',
      );
    }

    // Unsanitized OAuth error field must not leak into error message
    {
      const unsafeError = `bad error with spaces ${TEST_CLIENT_SECRET} <script>`;
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async () => jsonResponse({ error: unsafeError }, { status: 400 }),
      });
      await assert.rejects(
        () => client.exchangeRefreshToken(),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.code, 'DRIVE_AUTH_FAILED');
          assert.ok(!err.message.includes('<script>'));
          assert.ok(!err.message.includes(TEST_CLIENT_SECRET));
          return true;
        },
      );
    }

    // HTML response on about -> DRIVE_ACCOUNT_CHECK_FAILED
    {
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async () => htmlResponse('<html><body>Error</body></html>', 500),
      });
      await assert.rejects(
        () => client.verifyTargetAccount(TEST_ACCESS_TOKEN),
        (err) => err instanceof HttpError && err.status === 502 && err.code === 'DRIVE_ACCOUNT_CHECK_FAILED',
      );
    }

    // about without user.emailAddress -> DRIVE_ACCOUNT_CHECK_FAILED
    {
      const client = createGoogleDriveClient(makeBaseEnv(), {
        fetchImpl: async () => jsonResponse({ user: { displayName: 'Sin Email' } }),
      });
      await assert.rejects(
        () => client.verifyTargetAccount(TEST_ACCESS_TOKEN),
        (err) => err instanceof HttpError && err.status === 502 && err.code === 'DRIVE_ACCOUNT_CHECK_FAILED',
      );
    }
  });
});
