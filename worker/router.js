import {
  HttpError,
  applyCorsHeaders,
  classifyDatabaseError,
  errorPayload,
  jsonResponse,
  parseJsonObject,
  resolveCorsOrigin,
} from './errors.js';
import {
  createAnalista,
  createEquipo,
  createTipoFalla,
  deleteAnalista,
  deleteEquipo,
  deleteTipoFalla,
  getAllCatalogs,
  parseRequiredPositiveId,
  readScalarString,
  updateAnalista,
  updateEquipo,
  updateTipoFalla,
} from './catalogRepository.js';
import {
  allocateNextCorrelativo,
  createRegistro,
  deleteRegistroEvent,
  findRegistrosByCorrelativo,
  getRegistroStats,
  listRegistros,
  updateRegistroEvent,
} from './registroRepository.js';
import { createCierre, exportCierresJson, listCierres } from './cierreRepository.js';
import {
  deletePushSubscription,
  processAdminOltStatusChangesForPush,
  processNewNocOrdersForPush,
  processSmartOltStatusChangesForPush,
  sendDerivacionPushToTecnico,
  sendOperacionesNotificationToNoc,
  upsertPushSubscription,
} from './pushRepository.js';
import { listNotificaciones, saveNotificacion } from './notificacionesRepository.js';
import {
  getSmartOltSnapshot,
  saveSmartOltSnapshot,
  verifySmartOltIngestToken,
} from './smartOltRepository.js';
import { getAdminOltClient } from './adminOltClient.js';
import { getAdminOltSnapshot, saveAdminOltSnapshot } from './adminOltRepository.js';
import { deleteOrdenSae, listOrdenesSae, syncTrackedSaeOrders } from './ordenesSaeRepository.js';
import { getSaePlusClient } from './saePlusClient.js';
import { getVapidConfig } from './webPush.js';
import { authenticateRequest, loginWithClave, requireRoles } from './authRepository.js';
import { executeBackupAndTeardown, getTeardownStatus } from './systemTeardownService.js';
import {
  getIntegrationControls,
  isIntegrationEnabled,
  updateIntegrationControls,
} from './integrationControlsRepository.js';
import {
  getMutedNotificationKeys,
  listNotificationTargets,
  updateNotificationTargets,
} from './notificationTargetsRepository.js';
import {
  createUser,
  deleteUser,
  listActiveTechnicians,
  listUsers,
  updateUser,
} from './userRepository.js';
import {
  createDerivacion,
  deleteDerivacionBySuperadmin,
  listDerivaciones,
  listDerivacionesForTecnico,
  markDerivacionesVistoByTecnico,
  updateDerivacionBySuperadmin,
  updateDerivacionByTecnicoWithEvent,
} from './derivacionesRepository.js';

function buildOperacionesNotifRecordInput(derivacion, notificationEvent) {
  const tipo = String(notificationEvent?.tipo || '');
  const actorNombre = String(notificationEvent?.actorNombre || 'Operaciones').trim();
  const comentario = String(notificationEvent?.comentario || '').trim();
  const idEvento = String(
    derivacion?.idEvento || derivacion?.correlativo || `#${derivacion?.id || ''}`
  ).trim();
  const contextParts = [derivacion?.tipoFalla, derivacion?.olt]
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  const contextSuffix = contextParts.length > 0 ? ` (${contextParts.join(' · ')})` : '';
  const commentSuffix = comentario ? ` · "${comentario}"` : '';

  let titulo = `Actualización de Operaciones · ${idEvento}`;
  let mensaje = `${actorNombre} actualizó la orden${contextSuffix}`;
  if (tipo === 'operaciones_finalizada') {
    titulo = `Operaciones finalizó · ${idEvento}`;
    mensaje = `${actorNombre} marcó como finalizada la orden${contextSuffix}${commentSuffix}`;
  } else if (tipo === 'operaciones_recibida') {
    titulo = `Operaciones recibió · ${idEvento}`;
    mensaje = `${actorNombre} marcó como recibida la orden${contextSuffix}${commentSuffix}`;
  } else if (tipo === 'operaciones_comentario') {
    titulo = `Comentario de Operaciones · ${idEvento}`;
    mensaje = `${actorNombre}: ${comentario}`;
  }

  return {
    tipo,
    categoria: 'operaciones',
    destinoRol: 'noc',
    titulo,
    mensaje,
    actorUsuarioId: notificationEvent?.actorUsuarioId ?? null,
    actorNombre,
    derivacionId: derivacion?.id ?? null,
    correlativo: derivacion?.correlativo || null,
    payload: {
      derivacionId: derivacion?.id ?? null,
      correlativo: derivacion?.correlativo || '',
      idEvento: derivacion?.idEvento || '',
      tipoFalla: derivacion?.tipoFalla || '',
      olt: derivacion?.olt || '',
      cajaNap: derivacion?.cajaNap || '',
      areaDerivada: derivacion?.areaDerivada || '',
      estado: derivacion?.estado || '',
      actorUsuarioId: notificationEvent?.actorUsuarioId ?? null,
      actorNombre,
      recibidoPorNombre: derivacion?.recibidoPorNombre || null,
      recibidoAt: derivacion?.recibidoAt || null,
      comentario,
      comentarioAt: derivacion?.comentarioAt || null,
    },
  };
}

const STATIC_ROUTES = {
  '/health': ['GET'],
  '/auth/login': ['POST'],
  '/auth/me': ['GET'],
  '/usuarios': ['GET', 'POST'],
  '/system/teardown/status': ['GET'],
  '/system/backup-and-destroy': ['POST'],
  '/system/integrations': ['GET', 'PUT'],
  '/system/notification-targets': ['GET', 'PUT'],
  '/derivaciones': ['GET', 'POST'],
  '/derivaciones/destinos': ['GET'],
  '/tecnico/derivaciones': ['GET'],
  '/tecnico/derivaciones/visto': ['POST'],
  '/notificaciones': ['GET'],
  '/catalogs': ['GET'],
  '/catalogs/analistas': ['GET', 'POST'],
  '/catalogs/equipos': ['GET', 'POST'],
  '/catalogs/tipos-falla': ['GET', 'POST'],
  '/stats': ['GET'],
  '/next-id': ['GET'],
  '/registros': ['GET', 'POST'],
  '/cierres': ['GET', 'POST'],
  '/cierres/export': ['GET'],
  '/noc/ordenes': ['GET'],
  '/ordenes-sae': ['GET'],
  '/adminolt/status': ['GET'],
  '/smartolt/ingest': ['GET', 'POST'],
  '/smartolt/status': ['GET'],
  '/push/public-key': ['GET'],
  '/push/subscribe': ['POST'],
  '/push/unsubscribe': ['POST'],
};

const SMARTOLT_MAX_INGEST_BYTES = 131_072;
const SMARTOLT_DEFAULT_STALE_SECONDS = 180;

const D1_CAPABILITIES = {
  hasAcciones: true,
  hasFechaAccion: true,
  hasCreatedAt: true,
  hasClientUid: true,
  hasFechaActualizacion: true,
  hasObservacionActualizacion: true,
  hasCierresTable: true,
  hasCorrelativoSeq: true,
  equipoDescMaxLength: 150,
  coordenadasMaxLength: null,
};

export function normalizeApiPath(pathname) {
  let clean = String(pathname ?? '/').replace(/\/+/g, '/');
  if (!clean.startsWith('/')) clean = `/${clean}`;
  if (clean === '/api') {
    clean = '/';
  } else if (clean.startsWith('/api/')) {
    clean = clean.slice(4);
  }
  if (clean.length > 1) {
    clean = clean.replace(/\/+$/, '') || '/';
  }
  return clean;
}

function getAllowedOrigins(env) {
  const raw = env?.CORS_ALLOWED_ORIGINS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return ['*'];
}

function parseOptionalPositiveLimit(rawLimit, defaultValue) {
  const limitStr = readScalarString(rawLimit, 'limit');
  if (limitStr === '') return defaultValue;
  if (!/^\d+$/.test(limitStr) || Number.parseInt(limitStr, 10) <= 0) {
    throw new HttpError(400, 'El parámetro limit es inválido', 'INVALID_FILTER');
  }
  return Number.parseInt(limitStr, 10);
}

function isPushEnabled(env) {
  return typeof env?.PUSH_SENDER === 'function' || getVapidConfig(env).configured;
}

async function runBackgroundTask(ctx, taskPromise) {
  const safeTask = Promise.resolve(taskPromise).catch((err) => {
    console.error(
      JSON.stringify({
        level: 'error',
        scope: 'push',
        action: 'backgroundTask',
        error: err instanceof Error ? err.message : String(err),
      })
    );
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safeTask);
  } else {
    await safeTask;
  }
}

async function dispatchApi(request, env, routePath, query, ctx = null) {
  const method = String(request.method ?? 'GET').toUpperCase().trim();

  let corrParam = null;
  let catalogResource = null;
  let catalogIdParam = null;
  let userIdParam = null;
  let derivacionIdParam = null;
  let tecnicoDerivIdParam = null;
  let ordenSaeIdParam = null;
  let allowedMethods = STATIC_ROUTES[routePath] || null;

  if (!allowedMethods) {
    const ordenSaeMatch = routePath.match(/^\/ordenes-sae\/([^/]+)$/);
    const tecnicoDerivMatch = routePath.match(/^\/tecnico\/derivaciones\/([^/]+)$/);
    if (ordenSaeMatch) {
      allowedMethods = ['DELETE'];
      ordenSaeIdParam = ordenSaeMatch[1];
    } else if (tecnicoDerivMatch) {
      allowedMethods = ['PATCH'];
      tecnicoDerivIdParam = tecnicoDerivMatch[1];
    } else {
      const derivMatch = routePath.match(/^\/derivaciones\/([^/]+)$/);
      if (derivMatch) {
        allowedMethods = ['PUT', 'DELETE'];
        derivacionIdParam = derivMatch[1];
      } else {
        const userMatch = routePath.match(/^\/usuarios\/([^/]+)$/);
        if (userMatch) {
          allowedMethods = ['PUT', 'DELETE'];
          userIdParam = userMatch[1];
        } else {
          const catalogMatch = routePath.match(/^\/catalogs\/(analistas|equipos|tipos-falla)\/([^/]+)$/);
          if (catalogMatch) {
            allowedMethods = ['PUT', 'DELETE'];
            catalogResource = catalogMatch[1];
            catalogIdParam = catalogMatch[2];
          } else {
            const corrMatch = routePath.match(/^\/registros\/([^/]+)$/);
            if (corrMatch) {
              allowedMethods = ['GET', 'PUT', 'DELETE'];
              corrParam = corrMatch[1];
            }
          }
        }
      }
    }
  }

  if (!allowedMethods) {
    return errorPayload(404, 'Ruta no encontrada', 'NOT_FOUND');
  }

  if (method === 'OPTIONS') {
    return { status: 204, body: null };
  }

  if (!allowedMethods.includes(method)) {
    return errorPayload(405, 'Método no permitido', 'METHOD_NOT_ALLOWED');
  }

  if (routePath === '/push/public-key') {
    const vapid = getVapidConfig(env);
    return {
      status: 200,
      body: {
        ok: true,
        configured: vapid.configured,
        publicKey: vapid.publicKey,
      },
    };
  }

  const db = env?.DB || null;
  const isPublicBypassAuth =
    routePath === '/health' ||
    routePath === '/auth/login' ||
    routePath === '/smartolt/ingest';
  const session =
    !isPublicBypassAuth && db
      ? await authenticateRequest(request, env, db, { required: false })
      : null;

  const isTecnicoAllowedRoute =
    isPublicBypassAuth ||
    routePath === '/auth/me' ||
    routePath === '/tecnico/derivaciones' ||
    routePath === '/tecnico/derivaciones/visto' ||
    routePath === '/push/subscribe' ||
    routePath === '/push/unsubscribe' ||
    tecnicoDerivIdParam !== null;

  if (session?.rol === 'tecnico' && !isTecnicoAllowedRoute) {
    return errorPayload(403, 'Acceso restringido al portal de técnicos', 'FORBIDDEN_ROLE');
  }

  if (routePath === '/noc/ordenes') {
    if (env?.DB) {
      const saeState = await isIntegrationEnabled(env.DB, 'saeplus');
      if (!saeState.enabled) {
        return {
          status: 200,
          body: {
            ok: true,
            disabled: true,
            disabledAt: saeState.updatedAt,
            disabledBy: saeState.updatedBy,
            data: [],
            totalCount: 0,
            returnedCount: 0,
            truncated: false,
            fetchedAt: '',
            queriedAt: '',
            fromCache: false,
          },
        };
      }
    }

    const refreshStr = readScalarString(query.refresh ?? null, 'refresh').toLowerCase();
    const forceRefresh = refreshStr === '1' || refreshStr === 'true';
    const saeClient = env?.SAE_CLIENT && typeof env.SAE_CLIENT.fetchAsignarImprimirOrdenes === 'function'
      ? env.SAE_CLIENT
      : getSaePlusClient(env);
    const result = await saeClient.fetchAsignarImprimirOrdenes({ forceRefresh });
    if (!result.fromCache && env?.DB) {
      await runBackgroundTask(ctx, syncTrackedSaeOrders(env.DB, saeClient, result.orders));
      if (isPushEnabled(env)) {
        await runBackgroundTask(ctx, processNewNocOrdersForPush(env.DB, env, result.orders));
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: result.orders,
        totalCount: result.totalCount,
        returnedCount: result.returnedCount,
        truncated: result.truncated,
        fetchedAt: result.fetchedAt,
        queriedAt: result.queriedAt || result.fetchedAt,
        fromCache: Boolean(result.fromCache),
      },
    };
  }

  if (routePath === '/adminolt/status') {
    if (env?.DB) {
      const adminOltState = await isIntegrationEnabled(env.DB, 'adminolt');
      if (!adminOltState.enabled) {
        return {
          status: 200,
          body: {
            ok: true,
            disabled: true,
            disabledAt: adminOltState.updatedAt,
            disabledBy: adminOltState.updatedBy,
            data: { olts: [], hubOnus: [] },
            excludedCount: 0,
            fetchedAt: '',
            fromCache: false,
          },
        };
      }
    }

    const refreshStr = readScalarString(query.refresh ?? null, 'refresh').toLowerCase();
    const forceRefresh = refreshStr === '1' || refreshStr === 'true';

    if (!forceRefresh && env?.DB) {
      try {
        const stored = await getAdminOltSnapshot(env.DB);
        if (stored && stored.isFresh) {
          let mutedNotificationKeys = [];
          try {
            mutedNotificationKeys = await getMutedNotificationKeys(env.DB, 'adminolt');
          } catch {
            mutedNotificationKeys = [];
          }
          return {
            status: 200,
            body: {
              ok: true,
              data: {
                olts: stored.olts,
                hubOnus: stored.hubOnus,
              },
              excludedCount: stored.excludedCount,
              fetchedAt: stored.fetchedAt,
              fromCache: true,
              ...(mutedNotificationKeys.length > 0 ? { mutedNotificationKeys } : {}),
            },
          };
        }
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            scope: 'adminolt',
            action: 'snapshot.read',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }

    const adminOltClient =
      env?.ADMINOLT_CLIENT && typeof env.ADMINOLT_CLIENT.fetchMonitorSnapshot === 'function'
        ? env.ADMINOLT_CLIENT
        : getAdminOltClient(env);
    const result = await adminOltClient.fetchMonitorSnapshot({ forceRefresh });
    if (!result.fromCache && env?.DB) {
      try {
        await saveAdminOltSnapshot(env.DB, result);
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            scope: 'adminolt',
            action: 'snapshot.save',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
      if (isPushEnabled(env)) {
        await runBackgroundTask(ctx, processAdminOltStatusChangesForPush(env.DB, env, result));
      }
    }
    let mutedNotificationKeys = [];
    if (env?.DB) {
      try {
        mutedNotificationKeys = await getMutedNotificationKeys(env.DB, 'adminolt');
      } catch {
        mutedNotificationKeys = [];
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          olts: result.olts,
          hubOnus: result.hubOnus,
        },
        excludedCount: result.excludedCount,
        fetchedAt: result.fetchedAt,
        fromCache: Boolean(result.fromCache),
        ...(mutedNotificationKeys.length > 0 ? { mutedNotificationKeys } : {}),
      },
    };
  }

  if (!db) {
    throw new HttpError(500, 'Base de datos D1 no configurada', 'DB_NOT_BOUND');
  }

  const readBody = async () => {
    const raw = await request.text();
    return parseJsonObject(raw);
  };

  if (routePath === '/auth/login') {
    const body = await readBody();
    const loginSession = await loginWithClave(db, env, body);
    return {
      status: 200,
      body: {
        ok: true,
        ...loginSession,
      },
    };
  }

  if (routePath === '/auth/me') {
    if (!session) {
      throw new HttpError(401, 'Autenticación requerida', 'UNAUTHORIZED');
    }
    return {
      status: 200,
      body: {
        ok: true,
        user: {
          id: session.userId,
          nombre: session.nombre,
          rol: session.rol,
          area: session.area,
        },
        expiresAt: new Date(session.exp).toISOString(),
      },
    };
  }

  if (routePath === '/system/teardown/status') {
    requireRoles(session, ['superadmin']);
    return {
      status: 200,
      body: {
        ok: true,
        ...(await getTeardownStatus(env, db, env?.CIERRES_KV || null)),
      },
    };
  }

  if (routePath === '/system/backup-and-destroy') {
    requireRoles(session, ['superadmin']);
    const body = await readBody();
    const result = await executeBackupAndTeardown(env, db, env?.CIERRES_KV || null, session, {
      confirmText: body.confirmText,
      clave: body.clave,
    });
    return {
      status: 200,
      body: {
        ok: true,
        ...result,
      },
    };
  }

  if (routePath === '/system/integrations') {
    if (method === 'GET') {
      requireRoles(session, ['superadmin', 'admin', 'analista']);
      return {
        status: 200,
        body: {
          ok: true,
          ...(await getIntegrationControls(db)),
        },
      };
    }

    requireRoles(session, ['superadmin']);
    const body = await readBody();
    return {
      status: 200,
      body: {
        ok: true,
        ...(await updateIntegrationControls(db, body, session)),
      },
    };
  }

  if (routePath === '/system/notification-targets') {
    if (method === 'GET') {
      requireRoles(session, ['superadmin', 'admin', 'analista']);
      return {
        status: 200,
        body: {
          ok: true,
          ...(await listNotificationTargets(db)),
        },
      };
    }

    requireRoles(session, ['superadmin']);
    const body = await readBody();
    return {
      status: 200,
      body: {
        ok: true,
        ...(await updateNotificationTargets(db, body, session)),
      },
    };
  }

  if (routePath === '/usuarios') {
    requireRoles(session, ['superadmin', 'admin']);
    if (method === 'GET') {
      return {
        status: 200,
        body: {
          ok: true,
          data: await listUsers(db, session.rol),
        },
      };
    }
    const body = await readBody();
    const created = await createUser(db, body, session.rol);
    return {
      status: 201,
      body: {
        ok: true,
        data: created,
      },
    };
  }

  if (userIdParam !== null) {
    requireRoles(session, ['superadmin', 'admin']);
    const targetUserId = parseRequiredPositiveId(userIdParam, 'El ID del usuario es inválido', 'INVALID_ID');
    if (method === 'PUT') {
      const body = await readBody();
      const updated = await updateUser(db, targetUserId, body, session.rol, session.userId);
      return {
        status: 200,
        body: { ok: true, data: updated },
      };
    }
    const deleted = await deleteUser(db, targetUserId, session.rol);
    return {
      status: 200,
      body: { ok: true, id: deleted.id, deleted: true },
    };
  }

  if (routePath === '/derivaciones/destinos') {
    requireRoles(session, ['superadmin', 'admin', 'analista']);
    return {
      status: 200,
      body: {
        ok: true,
        data: await listActiveTechnicians(db),
      },
    };
  }

  if (routePath === '/derivaciones') {
    requireRoles(session, ['superadmin', 'admin', 'analista']);
    if (method === 'GET') {
      const rawIncludeHidden = readScalarString(
        query.include_hidden ?? query.includeHidden ?? null,
        'include_hidden'
      ).toLowerCase();
      const includeHidden =
        session.rol === 'superadmin' &&
        (rawIncludeHidden === '1' || rawIncludeHidden === 'true');
      const result = await listDerivaciones(db, {
        estado: query.estado ?? null,
        tecnicoUsuarioId: query.tecnico_usuario_id ?? query.tecnicoUsuarioId ?? null,
        q: query.q ?? null,
        month: query.month ?? null,
        limit: query.limit ?? null,
        includeHidden,
      });
      return {
        status: 200,
        body: {
          ok: true,
          data: result.data,
          stats: result.stats,
        },
      };
    }
    const body = await readBody();
    const created = await createDerivacion(db, body, session);
    if (created?.derivacion) {
      await runBackgroundTask(ctx, sendDerivacionPushToTecnico(db, env, created.derivacion));
    }
    return {
      status: 201,
      body: {
        ok: true,
        data: created.derivacion,
        registroFinalizado: created.registroFinalizado,
      },
    };
  }

  if (routePath === '/notificaciones') {
    requireRoles(session, ['superadmin', 'admin', 'analista']);
    const requestedCategoria = readScalarString(query.categoria ?? null, 'categoria').toLowerCase();
    const requestedDestino = readScalarString(
      query.destino ?? query.destinoRol ?? null,
      'destino'
    ).toLowerCase();

    if (session.rol === 'analista') {
      if (
        (requestedDestino !== '' && requestedDestino !== 'noc') ||
        (requestedCategoria !== '' && requestedCategoria !== 'operaciones')
      ) {
        throw new HttpError(
          403,
          'No tienes permisos para consultar el historial completo de notificaciones',
          'FORBIDDEN_ROLE'
        );
      }
    }

    const result = await listNotificaciones(db, {
      sinceId: query.since_id ?? query.sinceId ?? null,
      month: query.month ?? null,
      date: query.date ?? null,
      categoria: session.rol === 'analista' ? 'operaciones' : query.categoria ?? null,
      tipo: query.tipo ?? null,
      destino: session.rol === 'analista' ? 'noc' : query.destino ?? query.destinoRol ?? null,
      q: query.q ?? null,
      page: query.page ?? null,
      limit: query.limit ?? null,
    });
    return {
      status: 200,
      body: {
        ok: true,
        data: result.data,
        maxId: result.maxId,
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
        hasMore: result.hasMore,
      },
    };
  }

  if (derivacionIdParam !== null) {
    requireRoles(session, ['superadmin']);
    if (method === 'PUT') {
      const body = await readBody();
      const updated = await updateDerivacionBySuperadmin(db, derivacionIdParam, body);
      return {
        status: 200,
        body: { ok: true, data: updated },
      };
    }
    const deleted = await deleteDerivacionBySuperadmin(db, derivacionIdParam);
    return {
      status: 200,
      body: { ok: true, id: deleted.id, deleted: true },
    };
  }

  if (routePath === '/tecnico/derivaciones') {
    requireRoles(session, ['tecnico']);
    const result = await listDerivacionesForTecnico(db, session.userId, {
      estado: query.estado ?? null,
      q: query.q ?? null,
    });
    return {
      status: 200,
      body: {
        ok: true,
        data: result.data,
        stats: result.stats,
      },
    };
  }

  if (routePath === '/tecnico/derivaciones/visto') {
    requireRoles(session, ['tecnico']);
    const body = await readBody();
    const result = await markDerivacionesVistoByTecnico(db, session.userId, body);
    return {
      status: 200,
      body: {
        ok: true,
        ...result,
      },
    };
  }

  if (tecnicoDerivIdParam !== null) {
    requireRoles(session, ['tecnico']);
    const body = await readBody();
    const result = await updateDerivacionByTecnicoWithEvent(
      db,
      tecnicoDerivIdParam,
      session.userId,
      body
    );
    const updated = result.derivacion;
    if (result.notificationEvent) {
      const notifInput = buildOperacionesNotifRecordInput(updated, result.notificationEvent);
      const savedNotif = await saveNotificacion(db, notifInput);
      if (isPushEnabled(env) && savedNotif) {
        await runBackgroundTask(ctx, sendOperacionesNotificationToNoc(db, env, savedNotif));
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        data: updated,
      },
    };
  }

  if (ordenSaeIdParam !== null) {
    requireRoles(session, ['superadmin']);
    const deletedOrden = await deleteOrdenSae(db, ordenSaeIdParam);
    return {
      status: 200,
      body: { ok: true, id: deletedOrden.id, deleted: true },
    };
  }

  if (routePath === '/ordenes-sae') {
    const hasBearerAdmin =
      session && (session.rol === 'admin' || session.rol === 'superadmin');
    const requestRole = String(request.headers.get('X-Noc-Role') || '').trim().toLowerCase();
    if (!hasBearerAdmin && (session || requestRole !== 'admin')) {
      return errorPayload(403, 'Acceso restringido', 'ADMIN_ONLY');
    }

    const syncParam = readScalarString(query.sync ?? null, 'sync').toLowerCase();
    let syncSummary = null;
    if (syncParam === '1' || syncParam === 'true') {
      const saeState = await isIntegrationEnabled(db, 'saeplus');
      if (!saeState.enabled) {
        syncSummary = {
          attempted: false,
          ok: false,
          disabled: true,
          trackedAdded: 0,
          checked: 0,
          finalizedSaved: 0,
          cancelledStopped: 0,
          expiredStopped: 0,
          error: 'SaePlus está desactivado temporalmente',
        };
      } else {
        const saeClient =
          env?.SAE_CLIENT && typeof env.SAE_CLIENT.fetchAsignarImprimirOrdenes === 'function'
            ? env.SAE_CLIENT
            : getSaePlusClient(env);
        try {
          const liveRes = await saeClient.fetchAsignarImprimirOrdenes({ forceRefresh: true });
          const statsSync = await syncTrackedSaeOrders(db, saeClient, liveRes?.orders || []);
          syncSummary = {
            attempted: true,
            ok: true,
            ...statsSync,
          };
        } catch (err) {
          syncSummary = {
            attempted: true,
            ok: false,
            trackedAdded: 0,
            checked: 0,
            finalizedSaved: 0,
            cancelledStopped: 0,
            expiredStopped: 0,
            error: err instanceof Error && err.message ? err.message : 'Error al sincronizar con SaePlus',
          };
        }
      }
    }

    const month = readScalarString(query.month ?? null, 'month');
    const analistaId = readScalarString(query.analista_id ?? null, 'analista_id');
    const q = readScalarString(query.q ?? null, 'q');
    const limit = parseOptionalPositiveLimit(query.limit ?? null, 500);
    const result = await listOrdenesSae(db, {
      month,
      analistaId: analistaId !== '' ? analistaId : null,
      q,
      limit,
    });
    return {
      status: 200,
      body: {
        ok: true,
        data: result.data,
        stats: result.stats,
        ...(syncSummary ? { sync: syncSummary } : {}),
      },
    };
  }

  if (routePath === '/health') {
    await db.prepare('SELECT 1 AS ok').first();
    return {
      status: 200,
      body: {
        ok: true,
        database: 'connected',
        capabilities: { ...D1_CAPABILITIES },
      },
    };
  }

  if (routePath === '/catalogs') {
    return {
      status: 200,
      body: {
        ok: true,
        data: await getAllCatalogs(db),
      },
    };
  }

  const staticCatalogMatch = routePath.match(/^\/catalogs\/(analistas|equipos|tipos-falla)$/);
  if (staticCatalogMatch) {
    const resource = staticCatalogMatch[1];
    if (method === 'GET') {
      const all = await getAllCatalogs(db);
      const key = resource === 'tipos-falla' ? 'tiposFalla' : resource;
      return {
        status: 200,
        body: { ok: true, data: all[key] },
      };
    }

    const body = await readBody();
    let created;
    if (resource === 'analistas') {
      created = await createAnalista(db, body);
    } else if (resource === 'equipos') {
      created = await createEquipo(db, body, D1_CAPABILITIES.equipoDescMaxLength);
    } else {
      created = await createTipoFalla(db, body);
    }

    return {
      status: 201,
      body: { ok: true, data: created },
    };
  }

  if (catalogResource !== null && catalogIdParam !== null) {
    const itemId = parseRequiredPositiveId(catalogIdParam, 'El ID del catálogo es inválido', 'INVALID_ID');

    if (method === 'PUT') {
      const body = await readBody();
      let updated;
      if (catalogResource === 'analistas') {
        updated = await updateAnalista(db, itemId, body);
      } else if (catalogResource === 'equipos') {
        updated = await updateEquipo(db, itemId, body, D1_CAPABILITIES.equipoDescMaxLength);
      } else {
        updated = await updateTipoFalla(db, itemId, body);
      }
      return {
        status: 200,
        body: { ok: true, data: updated },
      };
    }

    let deleted;
    if (catalogResource === 'analistas') {
      deleted = await deleteAnalista(db, itemId);
    } else if (catalogResource === 'equipos') {
      deleted = await deleteEquipo(db, itemId);
    } else {
      deleted = await deleteTipoFalla(db, itemId);
    }
    return {
      status: 200,
      body: { ok: true, id: deleted.id, deleted: true },
    };
  }

  if (routePath === '/stats') {
    return {
      status: 200,
      body: { ok: true, data: await getRegistroStats(db) },
    };
  }

  if (routePath === '/next-id') {
    const next = await allocateNextCorrelativo(db);
    return {
      status: 200,
      body: { ok: true, corr: next.corr, id: next.id },
    };
  }

  if (corrParam !== null) {
    if (method === 'PUT') {
      requireRoles(session, ['superadmin']);
      const body = await readBody();
      const updatedEvent = await updateRegistroEvent(db, corrParam, body);
      return {
        status: 200,
        body: { ok: true, corr: updatedEvent.corr, data: updatedEvent.data },
      };
    }
    if (method === 'DELETE') {
      requireRoles(session, ['superadmin']);
      const deletedEvent = await deleteRegistroEvent(db, corrParam);
      return {
        status: 200,
        body: {
          ok: true,
          corr: deletedEvent.corr,
          deleted: true,
          deletedRows: deletedEvent.deletedRows,
        },
      };
    }
    const rows = await findRegistrosByCorrelativo(db, corrParam);
    if (rows.length === 0) {
      return errorPayload(404, 'Evento no encontrado', 'NOT_FOUND');
    }
    return {
      status: 200,
      body: { ok: true, data: rows },
    };
  }

  if (routePath === '/registros') {
    if (method === 'GET') {
      const result = await listRegistros(db, query);
      return {
        status: 200,
        body: {
          ok: true,
          data: result.data,
          maxId: result.maxId,
          totalCount: result.totalCount,
        },
      };
    }

    const body = await readBody();
    const created = await createRegistro(db, body);
    return {
      status: created.deduplicated ? 200 : 201,
      body: {
        ok: true,
        data: created.data,
        id: created.id,
        corr: created.corr,
        reassigned: created.reassigned,
        deduplicated: created.deduplicated,
      },
    };
  }

  if (routePath === '/cierres/export') {
    const month = readScalarString(query.month ?? null, 'month');
    const exported = await exportCierresJson(env?.CIERRES_KV, {
      month: month !== '' ? month : null,
      db,
    });
    return {
      status: 200,
      rawText: exported.content,
      extraHeaders: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exported.filename}"`,
      },
    };
  }

  if (routePath === '/cierres') {
    if (method === 'GET') {
      const limit = parseOptionalPositiveLimit(query.limit ?? null, 30);
      const month = readScalarString(query.month ?? null, 'month');
      const result = await listCierres(env?.CIERRES_KV, {
        limit,
        month: month !== '' ? month : null,
        db,
      });
      return {
        status: 200,
        body: {
          ok: true,
          data: result.data,
          migrationRequired: result.migrationRequired,
          storage: result.storage,
        },
      };
    }

    const body = await readBody();
    const created = await createCierre(env?.CIERRES_KV, db, body);
    return {
      status: 201,
      body: {
        ok: true,
        id: created.id,
        persisted: created.persisted,
        storage: created.storage,
        data: created.data,
      },
    };
  }

  if (routePath === '/smartolt/ingest') {
    verifySmartOltIngestToken(request, env);

    const smartOltState = await isIntegrationEnabled(db, 'smartolt');
    if (method === 'GET') {
      return {
        status: 200,
        body: {
          ok: true,
          enabled: smartOltState.enabled,
          disabled: !smartOltState.enabled,
          disabledAt: smartOltState.enabled ? null : smartOltState.updatedAt,
        },
      };
    }

    if (!smartOltState.enabled) {
      return {
        status: 200,
        body: {
          ok: true,
          disabled: true,
          paused: true,
          ignored: true,
          receivedAt: null,
          agentStatus: 'disabled',
        },
      };
    }

    const contentLength = Number(request.headers.get('content-length'));
    if (contentLength > SMARTOLT_MAX_INGEST_BYTES) {
      throw new HttpError(413, 'Payload excede el límite de 128 KB', 'PAYLOAD_TOO_LARGE');
    }

    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > SMARTOLT_MAX_INGEST_BYTES) {
      throw new HttpError(413, 'Payload excede el límite de 128 KB', 'PAYLOAD_TOO_LARGE');
    }

    const body = parseJsonObject(raw);
    const saved = await saveSmartOltSnapshot(db, body);

    if (body?.agentHealth?.status === 'ok' && body?.snapshot && isPushEnabled(env)) {
      await runBackgroundTask(ctx, processSmartOltStatusChangesForPush(db, env, body.snapshot));
    }

    return {
      status: 200,
      body: {
        ok: true,
        receivedAt: saved.receivedAt,
        agentStatus: saved.agentStatus,
      },
    };
  }

  if (routePath === '/smartolt/status') {
    const smartOltState = await isIntegrationEnabled(db, 'smartolt');
    if (!smartOltState.enabled) {
      return {
        status: 200,
        body: {
          ok: true,
          disabled: true,
          disabledAt: smartOltState.updatedAt,
          disabledBy: smartOltState.updatedBy,
          hasData: false,
          stale: false,
          ageSeconds: null,
          agentHealth: {
            status: 'disabled',
            reason: 'Desactivado temporalmente',
          },
          data: null,
          collectedAt: null,
          receivedAt: null,
        },
      };
    }

    const rawStaleSec = Number(env?.SMARTOLT_STALE_AFTER_SECONDS ?? SMARTOLT_DEFAULT_STALE_SECONDS);
    const staleAfterSec =
      Number.isFinite(rawStaleSec) && rawStaleSec > 0
        ? rawStaleSec
        : SMARTOLT_DEFAULT_STALE_SECONDS;
    const status = await getSmartOltSnapshot(db, { staleAfterMs: staleAfterSec * 1000 });
    let mutedNotificationKeys = [];
    try {
      mutedNotificationKeys = await getMutedNotificationKeys(db, 'smartolt');
    } catch {
      mutedNotificationKeys = [];
    }
    return {
      status: 200,
      body: {
        ok: true,
        ...status,
        ...(mutedNotificationKeys.length > 0 ? { mutedNotificationKeys } : {}),
      },
    };
  }

  if (routePath === '/push/subscribe') {
    const body = await readBody();
    const subscriptionScope =
      session?.rol === 'tecnico'
        ? { role: 'tecnico', userId: session.userId, authenticated: true }
        : session
          ? { role: 'noc', userId: session.userId, authenticated: true }
          : { role: 'noc', userId: null, authenticated: false };
    const result = await upsertPushSubscription(
      db,
      body,
      request.headers.get('User-Agent') || '',
      subscriptionScope
    );
    return {
      status: 201,
      body: { ok: true, ...result },
    };
  }

  if (routePath === '/push/unsubscribe') {
    const body = await readBody();
    const result = await deletePushSubscription(db, body?.endpoint);
    return {
      status: 200,
      body: { ok: true, ...result },
    };
  }

  return errorPayload(404, 'Ruta no encontrada', 'NOT_FOUND');
}

export async function handleApiRequest(request, env, ctx = null) {
  const startedAt = Date.now();
  const url = new URL(request.url);
  const routePath = normalizeApiPath(url.pathname);
  const method = String(request.method ?? 'GET').toUpperCase();
  const corsOrigin = resolveCorsOrigin(request.headers.get('Origin'), getAllowedOrigins(env));

  const query = {};
  for (const [k, v] of url.searchParams.entries()) {
    query[k] = v;
  }

  try {
    const res = await dispatchApi(request, env, routePath, query, ctx);
    console.log(
      JSON.stringify({
        level: 'info',
        method,
        path: routePath,
        status: res.status,
        durationMs: Date.now() - startedAt,
      })
    );
    if (typeof res.rawText === 'string') {
      const headers = new Headers({
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        ...(res.extraHeaders || {}),
      });
      applyCorsHeaders(headers, corsOrigin);
      return new Response(res.rawText, { status: res.status, headers });
    }
    return jsonResponse(res.body, { status: res.status, corsOrigin });
  } catch (err) {
    const httpErr = err instanceof HttpError ? err : classifyDatabaseError(err);
    if (httpErr) {
      const payload = errorPayload(httpErr.status, httpErr.message, httpErr.code, httpErr.details);
      const logEntry = {
        level: 'error',
        method,
        path: routePath,
        status: payload.status,
        code: httpErr.code,
        error: httpErr.message,
        durationMs: Date.now() - startedAt,
      };
      if (httpErr !== err) {
        logEntry.rawError = err instanceof Error ? err.message : String(err);
      }
      console.error(JSON.stringify(logEntry));
      return jsonResponse(payload.body, { status: payload.status, corsOrigin });
    }

    console.error(
      JSON.stringify({
        level: 'error',
        method,
        path: routePath,
        status: 500,
        code: 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      })
    );
    const payload = errorPayload(500, 'Error interno del servidor', 'INTERNAL_ERROR');
    return jsonResponse(payload.body, { status: 500, corsOrigin });
  }
}
