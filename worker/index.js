import { handleApiRequest } from './router.js';
import {
  processAdminOltStatusChangesForPush,
  processNewNocOrdersForPush,
} from './pushRepository.js';
import { getAdminOltClient } from './adminOltClient.js';
import { saveAdminOltSnapshot } from './adminOltRepository.js';
import { getIntegrationControls } from './integrationControlsRepository.js';
import { syncTrackedSaeOrders } from './ordenesSaeRepository.js';
import { getSaePlusClient } from './saePlusClient.js';
import { getVapidConfig } from './webPush.js';

function isInternalSnapshotPath(pathname) {
  const raw = String(pathname || '');
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const candidates = [raw, decoded];
  for (const candidate of candidates) {
    const normalized = candidate.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
    if (normalized === '/_internal' || normalized.startsWith('/_internal/')) {
      return true;
    }
  }
  return false;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (isInternalSnapshotPath(url.pathname)) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env, ctx);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      if (url.pathname === '/tecnicos/') {
        const cleanUrl = new URL(url.toString());
        cleanUrl.pathname = '/tecnicos';
        return Response.redirect(cleanUrl.toString(), 307);
      }
      if (url.pathname === '/tecnicos') {
        const htmlUrl = new URL(url.toString());
        htmlUrl.pathname = '/tecnicos.html';
        const htmlRes = await env.ASSETS.fetch(new Request(htmlUrl.toString(), request));
        if (htmlRes.status >= 300 && htmlRes.status < 400) {
          const cleanUrl = new URL(url.toString());
          cleanUrl.pathname = '/tecnicos';
          return env.ASSETS.fetch(new Request(cleanUrl.toString(), request));
        }
        return htmlRes;
      }
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },

  async scheduled(controller, env, ctx) {
    const pushActive =
      typeof env?.PUSH_SENDER === 'function' || getVapidConfig(env).configured;

    const hasScheduledTime =
      controller?.scheduledTime !== undefined &&
      controller?.scheduledTime !== null &&
      controller?.scheduledTime !== '';
    const scheduledTimeMs = hasScheduledTime ? Number(controller.scheduledTime) : NaN;
    const runSaePlus =
      !Number.isFinite(scheduledTimeMs) || Math.floor(scheduledTimeMs / 60000) % 2 === 0;

    let saePlusEnabled = true;
    let adminOltEnabled = true;
    if (env?.DB) {
      try {
        const controls = await getIntegrationControls(env.DB);
        saePlusEnabled = controls.integrations.saeplus.enabled;
        adminOltEnabled = controls.integrations.adminolt.enabled;
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            scope: 'integrations',
            action: 'scheduled.readControls',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }

    const adminOltTask = async () => {
      const adminOltClient =
        env?.ADMINOLT_CLIENT &&
        (typeof env.ADMINOLT_CLIENT.fetchMonitorSnapshot === 'function' ||
          typeof env.ADMINOLT_CLIENT.keepAlive === 'function')
          ? env.ADMINOLT_CLIENT
          : getAdminOltClient(env);

      try {
        if (
          env?.DB &&
          pushActive &&
          typeof adminOltClient.fetchMonitorSnapshot === 'function'
        ) {
          const res = await adminOltClient.fetchMonitorSnapshot({ forceRefresh: true });
          await saveAdminOltSnapshot(env.DB, res);
          await processAdminOltStatusChangesForPush(env.DB, env, res);
        } else if (typeof adminOltClient.keepAlive === 'function') {
          await adminOltClient.keepAlive();
        }
      } catch (err) {
        if (err?.code === 'ADMINOLT_NOT_CONFIGURED') {
          return;
        }
        console.error(
          JSON.stringify({
            level: 'error',
            scope: 'adminolt',
            action: 'scheduled.sync',
            code: err?.code || 'ADMINOLT_SYNC_ERROR',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    };

    const saePlusTask = async () => {
      const saeClient =
        env?.SAE_CLIENT && typeof env.SAE_CLIENT.keepAlive === 'function'
          ? env.SAE_CLIENT
          : getSaePlusClient(env);

      try {
        await saeClient.keepAlive();
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            scope: 'saeplus',
            action: 'scheduled.keepAlive',
            code: err?.code || 'KEEPALIVE_ERROR',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }

      if (
        env?.DB &&
        typeof saeClient.fetchAsignarImprimirOrdenes === 'function'
      ) {
        try {
          const res = await saeClient.fetchAsignarImprimirOrdenes({ forceRefresh: true });
          const orders = res?.orders || [];
          await syncTrackedSaeOrders(env.DB, saeClient, orders);
          if (pushActive) {
            await processNewNocOrdersForPush(env.DB, env, orders);
          }
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              scope: 'saeplus',
              action: 'scheduled.pushSync',
              code: err?.code || 'PUSH_SYNC_ERROR',
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }
    };

    const task = Promise.allSettled([
      adminOltEnabled ? adminOltTask() : Promise.resolve(),
      runSaePlus && saePlusEnabled ? saePlusTask() : Promise.resolve(),
    ]);

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};
