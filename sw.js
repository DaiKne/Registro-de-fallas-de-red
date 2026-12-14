function toBase64Url(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function normalizeBase64Url(str) {
  return String(str ?? '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUint8Array(base64String) {
  const clean = String(base64String ?? '').trim();
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function serializeSubscription(sub) {
  if (!sub) return null;
  const endpoint = String(sub.endpoint || '').trim();
  if (!endpoint) return null;

  let p256dh = '';
  let auth = '';
  if (typeof sub.getKey === 'function') {
    const p256dhBuf = sub.getKey('p256dh');
    const authBuf = sub.getKey('auth');
    if (p256dhBuf) p256dh = toBase64Url(p256dhBuf);
    if (authBuf) auth = toBase64Url(authBuf);
  }

  if ((!p256dh || !auth) && typeof sub.toJSON === 'function') {
    const json = sub.toJSON();
    if (!p256dh && json?.keys?.p256dh) p256dh = normalizeBase64Url(json.keys.p256dh);
    if (!auth && json?.keys?.auth) auth = normalizeBase64Url(json.keys.auth);
  }

  if (!p256dh || !auth) return null;
  return {
    endpoint,
    keys: { p256dh, auth },
  };
}

function resolveNotificationTargetUrl(rawUrl) {
  const clean = String(rawUrl || './').trim();
  const scope = self.registration?.scope || self.location.origin + '/';
  if (clean.startsWith('/#')) {
    return new URL(clean.slice(1), scope).href;
  }
  if (clean.startsWith('#')) {
    return new URL(clean, scope).href;
  }
  return new URL(clean || './', scope).href;
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const title = String(payload?.title || 'NOC Wave');
  const body = String(payload?.body || 'Tienes una nueva notificación del NOC');
  const tag = payload?.tag ? String(payload.tag) : undefined;
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {};

  const iconUrl = new URL('icons/icon-192.png', self.registration?.scope || self.location.origin + '/').href;
  const badgeUrl = new URL('icons/badge-96.png', self.registration?.scope || self.location.origin + '/').href;

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        tag,
        data,
        icon: iconUrl,
        badge: badgeUrl,
        vibrate: [200, 100, 200],
        timestamp: Date.now(),
        renotify: Boolean(tag),
      }),
      Promise.resolve(self.navigator?.setAppBadge?.()).catch(() => {}),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientsList) => {
          for (const client of clientsList) {
            client.postMessage({ type: 'NOC_PUSH_RECEIVED', data });
          }
        })
        .catch(() => {}),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data =
    event.notification?.data && typeof event.notification.data === 'object'
      ? event.notification.data
      : {};
  const targetUrl = resolveNotificationTargetUrl(data.url || './');
  const scope = self.registration?.scope || self.location.origin + '/';

  event.waitUntil(
    (async () => {
      try {
        await self.navigator?.clearAppBadge?.();
      } catch {
        // Ignore App Badge errors on unsupported browsers
      }

      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      const scopedClient =
        clientsList.find((c) => String(c.url || '').startsWith(scope)) || clientsList[0] || null;

      if (scopedClient && 'focus' in scopedClient) {
        try {
          await scopedClient.focus();
          scopedClient.postMessage({ type: 'NOC_PUSH_CLICK', data });
          return;
        } catch {
          // Fall back to openWindow when mobile WebView/browser rejects focus()
        }
      }

      if (self.clients.openWindow) {
        const opened = await self.clients.openWindow(targetUrl);
        if (opened) {
          opened.postMessage?.({ type: 'NOC_PUSH_CLICK', data });
        }
      }
    })()
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const scope = self.registration?.scope || self.location.origin + '/';
      let applicationServerKey = event.oldSubscription?.options?.applicationServerKey || null;

      if (!applicationServerKey) {
        const keyUrl = new URL('api/push/public-key', scope).href;
        const res = await fetch(keyUrl, { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (!json?.configured || !json?.publicKey) return;
        applicationServerKey = base64UrlToUint8Array(json.publicKey);
      }

      const newSub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });

      const payload = serializeSubscription(newSub);
      if (!payload) return;

      const subscribeUrl = new URL('api/push/subscribe', scope).href;
      await fetch(subscribeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });

      const oldEndpoint = String(event.oldSubscription?.endpoint || '').trim();
      if (oldEndpoint && oldEndpoint !== payload.endpoint) {
        const unsubscribeUrl = new URL('api/push/unsubscribe', scope).href;
        await fetch(unsubscribeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ endpoint: oldEndpoint }),
        }).catch(() => {});
      }
    })().catch(() => {})
  );
});
