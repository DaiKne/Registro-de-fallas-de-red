/**
 * Pure Web Crypto Web Push (VAPID ES256 RFC 8292 + aes128gcm RFC 8291) utilities.
 */

const textEncoder = new TextEncoder();

const WEB_PUSH_INFO_PREFIX = textEncoder.encode('WebPush: info\0');
const CEK_INFO = textEncoder.encode('Content-Encoding: aes128gcm\0');
const NONCE_INFO = textEncoder.encode('Content-Encoding: nonce\0');

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected Uint8Array or ArrayBuffer');
}

export function concatUint8Arrays(...parts) {
  const arrays = parts.map(toUint8Array);
  const totalLength = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

export function base64UrlEncode(input) {
  const bytes = toUint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str) {
  const clean = String(str ?? '').trim();
  if (!clean || /[^A-Za-z0-9\-_+/=]/.test(clean)) {
    throw new Error('Base64url inválido');
  }
  const base64 = clean.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const DEFAULT_VAPID_SUBJECT = 'https://registro-noc.workers.dev';

function isForbiddenVapidHost(host) {
  const clean = String(host ?? '').trim().toLowerCase();
  return !clean || clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local');
}

function validateVapidSubject(rawSubject) {
  const clean = String(rawSubject ?? '').trim();
  if (!clean) return DEFAULT_VAPID_SUBJECT;
  if (/^mailto:/i.test(clean)) {
    const atIndex = clean.indexOf('@');
    const domain = atIndex >= 0 ? clean.slice(atIndex + 1) : '';
    return isForbiddenVapidHost(domain) ? DEFAULT_VAPID_SUBJECT : clean;
  }
  if (/^https:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      return isForbiddenVapidHost(parsed.hostname) ? DEFAULT_VAPID_SUBJECT : clean;
    } catch {
      return DEFAULT_VAPID_SUBJECT;
    }
  }
  return DEFAULT_VAPID_SUBJECT;
}

export async function generateVapidKeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const jwkPrivate = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  return {
    publicKey: base64UrlEncode(rawPublic),
    privateKey: String(jwkPrivate.d),
  };
}

export function getVapidConfig(env = {}) {
  const publicKey = String(env?.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = String(env?.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = validateVapidSubject(env?.VAPID_SUBJECT);

  if (!publicKey || !privateKey) {
    return { configured: false, publicKey: '', privateKey: '', subject };
  }

  try {
    const pubBytes = base64UrlDecode(publicKey);
    const privBytes = base64UrlDecode(privateKey);
    const valid = pubBytes.length === 65 && pubBytes[0] === 0x04 && privBytes.length === 32;
    if (!valid) {
      return { configured: false, publicKey: '', privateKey: '', subject };
    }
    return {
      configured: true,
      publicKey,
      privateKey,
      subject,
    };
  } catch {
    return { configured: false, publicKey: '', privateKey: '', subject };
  }
}

async function importVapidSigningKey(vapidConfig) {
  const pubBytes = base64UrlDecode(vapidConfig.publicKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('Clave pública VAPID inválida');
  }
  const x = base64UrlEncode(pubBytes.slice(1, 33));
  const y = base64UrlEncode(pubBytes.slice(33, 65));
  const privBytes = base64UrlDecode(vapidConfig.privateKey);
  if (privBytes.length !== 32) {
    throw new Error('Clave privada VAPID inválida');
  }

  return crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: vapidConfig.privateKey,
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

export async function createVapidAuthHeader(
  endpoint,
  vapidConfig,
  nowSec = Math.floor(Date.now() / 1000)
) {
  if (!vapidConfig?.configured) {
    throw new Error('VAPID no configurado');
  }
  const origin = new URL(endpoint).origin;
  const headerB64 = base64UrlEncode(
    textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  );
  const payloadB64 = base64UrlEncode(
    textEncoder.encode(
      JSON.stringify({
        aud: origin,
        exp: Math.floor(nowSec) + 12 * 3600,
        sub: vapidConfig.subject || DEFAULT_VAPID_SUBJECT,
      })
    )
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signingKey = await importVapidSigningKey(vapidConfig);
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      textEncoder.encode(signingInput)
    )
  );
  const jwt = `${signingInput}.${base64UrlEncode(signature)}`;
  return `vapid t=${jwt}, k=${vapidConfig.publicKey}`;
}

async function hmacSha256(keyBytes, dataBytes) {
  const rawKey = keyBytes.length > 0 ? keyBytes : new Uint8Array(32);
  const key = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExpandSha256(prk, info, length) {
  const blocks = [];
  let previous = new Uint8Array(0);
  let total = 0;
  let counter = 1;

  while (total < length) {
    const input = concatUint8Arrays(previous, info, new Uint8Array([counter]));
    previous = await hmacSha256(prk, input);
    blocks.push(previous);
    total += previous.length;
    counter += 1;
  }

  return concatUint8Arrays(...blocks).slice(0, length);
}

export async function encryptWebPushPayload(
  subscriptionKeys,
  payload,
  { salt = null, ephemeralKeyPair = null } = {}
) {
  const uaPublicBytes = base64UrlDecode(subscriptionKeys?.p256dh);
  const authBytes = base64UrlDecode(subscriptionKeys?.auth);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Clave p256dh de suscripción inválida');
  }
  if (authBytes.length !== 16) {
    throw new Error('Secreto auth de suscripción inválido');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const localKeyPair =
    ephemeralKeyPair ||
    (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    ));

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', localKeyPair.publicKey)
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      localKeyPair.privateKey,
      256
    )
  );

  const saltBytes = salt
    ? toUint8Array(salt)
    : crypto.getRandomValues(new Uint8Array(16));
  if (saltBytes.length !== 16) {
    throw new Error('Salt inválido para Web Push');
  }

  // RFC 8291 Section 3.3 / 3.4 key derivation
  const prkKey = await hmacSha256(authBytes, ecdhSecret);
  const keyInfo = concatUint8Arrays(WEB_PUSH_INFO_PREFIX, uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExpandSha256(prkKey, keyInfo, 32);

  const prk = await hmacSha256(saltBytes, ikm);
  const cek = await hkdfExpandSha256(prk, CEK_INFO, 16);
  const nonce = await hkdfExpandSha256(prk, NONCE_INFO, 12);

  const plaintextStr = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
  const plaintextBytes = textEncoder.encode(plaintextStr);
  const paddedPlaintext = concatUint8Arrays(plaintextBytes, new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey(
    'raw',
    cek,
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      aesKey,
      paddedPlaintext
    )
  );

  const header = new Uint8Array(21);
  header.set(saltBytes, 0);
  const view = new DataView(header.buffer);
  view.setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;

  return concatUint8Arrays(header, asPublicBytes, ciphertext);
}

export async function sendWebPushMessage(
  subscription,
  payload,
  vapidConfig,
  { fetchImpl = globalThis.fetch, ttl = 86400, urgency = 'high' } = {}
) {
  const endpoint = String(subscription?.endpoint ?? '').trim();
  const encryptedBody = await encryptWebPushPayload(subscription?.keys, payload);
  const authHeader = await createVapidAuthHeader(endpoint, vapidConfig);

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body: encryptedBody,
  });

  const status = Number(response?.status ?? 0);
  const ok = Boolean(response?.ok);
  let errorBody = '';
  if (!ok && typeof response?.text === 'function') {
    try {
      errorBody = String((await response.text()) ?? '').slice(0, 200);
    } catch {
      errorBody = '';
    }
  }
  return {
    ok,
    status,
    expired: status === 404 || status === 410,
    ...(errorBody ? { errorBody } : {}),
  };
}
