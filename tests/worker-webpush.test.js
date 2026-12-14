import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  base64UrlDecode,
  base64UrlEncode,
  concatUint8Arrays,
  createVapidAuthHeader,
  encryptWebPushPayload,
  generateVapidKeyPair,
  getVapidConfig,
  sendWebPushMessage,
} from '../worker/webPush.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.length ? keyBytes : new Uint8Array(32),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExpandSha256(prk, info, length) {
  const blocks = [];
  let prev = new Uint8Array(0);
  let total = 0;
  let counter = 1;
  while (total < length) {
    prev = await hmacSha256(prk, concatUint8Arrays(prev, info, new Uint8Array([counter])));
    blocks.push(prev);
    total += prev.length;
    counter += 1;
  }
  return concatUint8Arrays(...blocks).slice(0, length);
}

async function decryptAes128GcmPayload(encryptedBytes, subscriberKeyPair, authSecretBytes) {
  const salt = encryptedBytes.slice(0, 16);
  const view = new DataView(encryptedBytes.buffer, encryptedBytes.byteOffset, encryptedBytes.byteLength);
  const rs = view.getUint32(16, false);
  const keyIdLen = encryptedBytes[20];
  const asPublicBytes = encryptedBytes.slice(21, 21 + keyIdLen);
  const ciphertext = encryptedBytes.slice(21 + keyIdLen);

  assert.equal(rs, 4096);
  assert.equal(keyIdLen, 65);

  const uaPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', subscriberKeyPair.publicKey)
  );
  const asPublicKey = await crypto.subtle.importKey(
    'raw',
    asPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: asPublicKey },
      subscriberKeyPair.privateKey,
      256
    )
  );

  const prkKey = await hmacSha256(authSecretBytes, ecdhSecret);
  const keyInfo = concatUint8Arrays(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfExpandSha256(prkKey, keyInfo, 32);
  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpandSha256(prk, textEncoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSha256(prk, textEncoder.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext)
  );

  assert.equal(padded[padded.length - 1], 0x02);
  return textDecoder.decode(padded.slice(0, -1));
}

describe('worker/webPush VAPID and RFC 8291 encryption', () => {
  it('generates valid P-256 VAPID keys and signs ES256 JWT headers verified with Web Crypto', async () => {
    const keys = await generateVapidKeyPair();
    const pubBytes = base64UrlDecode(keys.publicKey);
    const privBytes = base64UrlDecode(keys.privateKey);
    assert.equal(pubBytes.length, 65);
    assert.equal(pubBytes[0], 0x04);
    assert.equal(privBytes.length, 32);

    assert.equal(getVapidConfig({}).configured, false);
    const config = getVapidConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: 'mailto:noc@wave.example',
    });
    assert.equal(config.configured, true);

    const header = await createVapidAuthHeader(
      'https://fcm.googleapis.com/fcm/send/abc123',
      config,
      1700000000
    );
    const match = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
    assert.ok(match);
    assert.equal(match[4], keys.publicKey);

    const jwtHeader = JSON.parse(textDecoder.decode(base64UrlDecode(match[1])));
    const jwtPayload = JSON.parse(textDecoder.decode(base64UrlDecode(match[2])));
    assert.deepEqual(jwtHeader, { typ: 'JWT', alg: 'ES256' });
    assert.deepEqual(jwtPayload, {
      aud: 'https://fcm.googleapis.com',
      exp: 1700000000 + 12 * 3600,
      sub: 'mailto:noc@wave.example',
    });

    const verifyKey = await crypto.subtle.importKey(
      'raw',
      pubBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const validSig = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      base64UrlDecode(match[3]),
      textEncoder.encode(`${match[1]}.${match[2]}`)
    );
    assert.equal(validSig, true);
  });

  it('encrypts Web Push payloads per RFC 8291 aes128gcm and round-trips cleanly', async () => {
    const subscriberKeyPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const uaPublicBytes = new Uint8Array(
      await crypto.subtle.exportKey('raw', subscriberKeyPair.publicKey)
    );
    const authSecret = crypto.getRandomValues(new Uint8Array(16));

    const payload = {
      title: 'Nuevo evento NOC',
      body: 'EV-I-0000001 · Avería de Red en HUB-CARUPANO',
      tag: 'noc-registro-1',
      data: { type: 'registro', corr: '0000001' },
    };

    const encrypted = await encryptWebPushPayload(
      {
        p256dh: base64UrlEncode(uaPublicBytes),
        auth: base64UrlEncode(authSecret),
      },
      payload
    );

    const decryptedText = await decryptAes128GcmPayload(encrypted, subscriberKeyPair, authSecret);
    assert.deepEqual(JSON.parse(decryptedText), payload);
  });

  it('sends Web Push HTTP request with required headers and flags 404/410 as expired', async () => {
    const keys = await generateVapidKeyPair();
    const vapid = getVapidConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
    });
    const subscriberKeyPair = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const uaPublicBytes = new Uint8Array(
      await crypto.subtle.exportKey('raw', subscriberKeyPair.publicKey)
    );
    const authSecret = crypto.getRandomValues(new Uint8Array(16));
    const sub = {
      endpoint: 'https://push.example.com/sub/1',
      keys: {
        p256dh: base64UrlEncode(uaPublicBytes),
        auth: base64UrlEncode(authSecret),
      },
    };

    const requests = [];
    const okRes = await sendWebPushMessage(sub, { title: 'Test' }, vapid, {
      fetchImpl: async (url, opts) => {
        requests.push({ url, opts });
        return { ok: true, status: 201 };
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 201);
    assert.equal(okRes.expired, false);
    assert.equal(requests[0].url, sub.endpoint);
    assert.equal(requests[0].opts.method, 'POST');
    assert.equal(requests[0].opts.headers['Content-Encoding'], 'aes128gcm');
    assert.equal(requests[0].opts.headers['Content-Type'], 'application/octet-stream');
    assert.match(requests[0].opts.headers.Authorization, /^vapid t=.+, k=.+$/);

    const goneRes = await sendWebPushMessage(sub, { title: 'Test' }, vapid, {
      fetchImpl: async () => ({ ok: false, status: 410 }),
    });
    assert.equal(goneRes.ok, false);
    assert.equal(goneRes.status, 410);
    assert.equal(goneRes.expired, true);
  });

  it('accepts standard Base64 (+/) in base64UrlDecode and rejects .local/.localhost VAPID_SUBJECT for Apple APNs compatibility', () => {
    const raw = new Uint8Array([0xfb, 0xff, 0x00, 0x3e, 0x3f]);
    const stdB64 = Buffer.from(raw).toString('base64');
    assert.match(stdB64, /[+/]/);
    assert.deepEqual(base64UrlDecode(stdB64), raw);

    const keys = {
      publicKey: base64UrlEncode(new Uint8Array(65).fill(0x04)),
      privateKey: base64UrlEncode(new Uint8Array(32).fill(0x11)),
    };

    const localMailConfig = getVapidConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: 'mailto:noc@registro-noc.local',
    });
    assert.equal(localMailConfig.subject, 'https://registro-noc.workers.dev');

    const localhostHttpsConfig = getVapidConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: 'https://localhost:8787',
    });
    assert.equal(localhostHttpsConfig.subject, 'https://registro-noc.workers.dev');

    const publicHttpsConfig = getVapidConfig({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
      VAPID_SUBJECT: 'https://noc.example.com',
    });
    assert.equal(publicHttpsConfig.subject, 'https://noc.example.com');
  });
});
