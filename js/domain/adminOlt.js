/**
 * Excluded OLT names that should not be monitored or shown in the AdminOLT view.
 */
export const EXCLUDED_OLT_NAMES = Object.freeze([
  'OLT1-R1-CGNAT1-CRPN',
  'OLT2-R1-CGNAT1-CRPN',
  'OLT2-Z2-ATAMO',
  'OLT1-R2-CGNAT1-CRPN',
]);

/**
 * Specific HUB ONUs monitored alongside the OLT catalog.
 */
export const MONITORED_HUB_ONUS = Object.freeze([
  Object.freeze({
    key: 'hub-isleta',
    sourceName: '4861-Kelvin-Rodriguez-HUB-Tortu',
    displayName: 'HUB - Isleta',
  }),
  Object.freeze({
    key: 'hub-boca-de-rio',
    sourceName: '17938-WAVE-HUB-BDR',
    displayName: 'HUB - Boca de Rio',
  }),
  Object.freeze({
    key: 'hub-boca-de-pozo',
    sourceName: '17992-HUB-BDPZ',
    displayName: 'HUB - Boca de Pozo',
  }),
  Object.freeze({
    key: 'hub-boca-de-pozo-corpoelec',
    sourceName: '17993-BDPZ-CORPOELEC',
    displayName: 'HUB - Boca de Pozo - Corpoelec',
  }),
]);

const EXCLUDED_OLT_NAME_SET = new Set(EXCLUDED_OLT_NAMES.map((item) => item.toUpperCase()));

function clean(value) {
  return String(value ?? '').trim();
}

function normalizeSearch(value) {
  return clean(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Returns true if the given OLT name matches one of the excluded OLTs (case- and whitespace-insensitive).
 */
export function isExcludedOltName(name) {
  const normalized = clean(name).toUpperCase();
  return normalized !== '' && EXCLUDED_OLT_NAME_SET.has(normalized);
}

/**
 * Removes excluded OLTs and returns the remaining entries sorted alphabetically in Spanish locale.
 */
export function filterMonitoredOlts(olts) {
  if (!Array.isArray(olts)) {
    return [];
  }
  return olts
    .filter((entry) => entry && typeof entry === 'object' && !isExcludedOltName(entry.name))
    .slice()
    .sort((a, b) => clean(a.name).localeCompare(clean(b.name), 'es'));
}

/**
 * Normalizes a raw AdminOLT catalog OLT and optional live status, stripping credentials and raw HTML.
 */
export function normalizeOltEntry(rawCatalog, liveStatus = null) {
  const parsedId = Number(rawCatalog?.id);
  const id = Number.isFinite(parsedId) && parsedId > 0 ? parsedId : 0;
  const parsedTotalOnus = Number(rawCatalog?.total_onus);
  const totalOnus = Number.isFinite(parsedTotalOnus) ? Math.max(0, Math.trunc(parsedTotalOnus)) : 0;

  let statusCode = 'unknown';
  let statusLabel = 'Desconocido';
  let uptime = '—';
  let uptimeShort = '—';
  let updatedAt = '';

  if (liveStatus && liveStatus.online === true) {
    statusCode = 'online';
    statusLabel = 'Online';
    uptime = clean(liveStatus.uptime_full || liveStatus.uptime) || '—';
    uptimeShort = clean(liveStatus.uptime || liveStatus.uptime_full) || '—';
    updatedAt = clean(liveStatus.updated_at);
  } else if (liveStatus && liveStatus.online === false) {
    statusCode = 'offline';
    statusLabel = liveStatus.timedOut ? 'Offline (sin respuesta)' : 'Offline';
    updatedAt = clean(liveStatus.updated_at);
  }

  return {
    id,
    key: `olt:${id}`,
    name: clean(rawCatalog?.name),
    statusCode,
    statusLabel,
    totalOnus,
    uptime,
    uptimeShort,
    updatedAt,
  };
}

/**
 * Maps a raw AdminOLT ONU status string into canonical statusCode, statusLabel, and statusRaw.
 */
export function normalizeHubOnuStatus(rawStatus) {
  const trimmed = clean(rawStatus);
  if (!trimmed) {
    return {
      statusCode: 'unknown',
      statusLabel: 'No encontrada',
      statusRaw: '',
    };
  }
  if (trimmed.toLowerCase() === 'online') {
    return {
      statusCode: 'online',
      statusLabel: 'Online',
      statusRaw: trimmed,
    };
  }
  return {
    statusCode: 'offline',
    statusLabel: trimmed,
    statusRaw: trimmed,
  };
}

/**
 * Normalizes a monitored HUB ONU entry from its target definition and optional AdminOLT row, stripping PII.
 */
export function normalizeHubOnuEntry(target, rawRow = null) {
  const key = clean(target?.key);
  const rawId = rawRow?.id;
  const parsedId = rawId !== null && rawId !== undefined && clean(rawId) !== '' ? Number(rawId) : NaN;
  const onuId = Number.isFinite(parsedId) ? parsedId : null;
  const rawStatus = clean(rawRow?.status_onu) || clean(rawRow?.status);
  const status = normalizeHubOnuStatus(rawStatus);

  return {
    key,
    stateKey: `onu:${key}`,
    sourceName: clean(target?.sourceName),
    displayName: clean(target?.displayName),
    onuId,
    oltName: clean(rawRow?.olt__name),
    statusCode: status.statusCode,
    statusLabel: status.statusLabel,
    statusRaw: status.statusRaw,
  };
}

function countStatuses(items) {
  let online = 0;
  let offline = 0;
  let unknown = 0;
  for (const item of items) {
    if (item?.statusCode === 'online') {
      online += 1;
    } else if (item?.statusCode === 'offline') {
      offline += 1;
    } else {
      unknown += 1;
    }
  }
  return { online, offline, unknown };
}

/**
 * Computes aggregate counts across normalized OLTs and monitored HUB ONUs.
 */
export function computeAdminOltStats({ olts = [], hubOnus = [] } = {}) {
  const safeOlts = Array.isArray(olts) ? olts : [];
  const safeHubs = Array.isArray(hubOnus) ? hubOnus : [];

  const oltCounts = countStatuses(safeOlts);
  const hubCounts = countStatuses(safeHubs);
  const totalOnus = safeOlts.reduce((sum, olt) => {
    const count = Number(olt?.totalOnus);
    return sum + (Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0);
  }, 0);

  return {
    totalOlts: safeOlts.length,
    oltsOnline: oltCounts.online,
    oltsOffline: oltCounts.offline,
    oltsUnknown: oltCounts.unknown,
    totalOnus,
    totalHubs: safeHubs.length,
    hubsOnline: hubCounts.online,
    hubsOffline: hubCounts.offline,
    hubsUnknown: hubCounts.unknown,
  };
}

function matchesFilter(item, searchableFields, statusFilter, normalizedQuery) {
  if (!item) return false;
  if (statusFilter && item.statusCode !== statusFilter) {
    return false;
  }
  if (!normalizedQuery) {
    return true;
  }
  return searchableFields.some((field) => normalizeSearch(field).includes(normalizedQuery));
}

/**
 * Filters OLTs and HUB ONUs by status ('', 'online', 'offline') and case-insensitive search query.
 */
export function filterAdminOltItems({ olts = [], hubOnus = [] } = {}, { status = '', query = '' } = {}) {
  const safeOlts = Array.isArray(olts) ? olts : [];
  const safeHubs = Array.isArray(hubOnus) ? hubOnus : [];
  const statusFilter = clean(status).toLowerCase();
  const normalizedQuery = normalizeSearch(query);

  return {
    olts: safeOlts.filter((olt) =>
      matchesFilter(olt, [olt?.name, olt?.statusLabel], statusFilter, normalizedQuery)
    ),
    hubOnus: safeHubs.filter((hub) =>
      matchesFilter(
        hub,
        [hub?.displayName, hub?.sourceName, hub?.oltName, hub?.statusLabel],
        statusFilter,
        normalizedQuery
      )
    ),
  };
}

function toSnapshotItems(snapshot) {
  const olts = Array.isArray(snapshot?.olts) ? snapshot.olts : [];
  const hubOnus = Array.isArray(snapshot?.hubOnus) ? snapshot.hubOnus : [];
  const items = [];

  for (const olt of olts) {
    const key = clean(olt?.key);
    if (!key) continue;
    items.push({
      key,
      kind: 'olt',
      name: clean(olt?.name),
      statusCode: clean(olt?.statusCode) || 'unknown',
      statusLabel: clean(olt?.statusLabel) || 'Desconocido',
    });
  }

  for (const hub of hubOnus) {
    const key = clean(hub?.stateKey);
    if (!key) continue;
    items.push({
      key,
      kind: 'onu',
      name: clean(hub?.displayName) || clean(hub?.sourceName),
      statusCode: clean(hub?.statusCode) || 'unknown',
      statusLabel: clean(hub?.statusLabel) || 'No encontrada',
    });
  }

  return items;
}

/**
 * Builds a state map keyed by item key/stateKey, preserving prior known online/offline state across unknown readings.
 */
export function buildAdminOltStateMap(snapshot, prevMap = {}) {
  const safePrev = prevMap && typeof prevMap === 'object' ? prevMap : {};
  const nextMap = {};

  for (const item of toSnapshotItems(snapshot)) {
    const prev = safePrev[item.key];
    if (
      item.statusCode === 'unknown' &&
      prev &&
      (prev.statusCode === 'online' || prev.statusCode === 'offline')
    ) {
      nextMap[item.key] = {
        kind: item.kind,
        name: item.name || clean(prev.name),
        statusCode: prev.statusCode,
        statusLabel: clean(prev.statusLabel),
      };
    } else {
      nextMap[item.key] = {
        kind: item.kind,
        name: item.name,
        statusCode: item.statusCode,
        statusLabel: item.statusLabel,
      };
    }
  }

  return nextMap;
}

/**
 * Detects known-to-known status transitions against a prior state map (ignoring unknown and brand-new items).
 */
export function detectAdminOltStateChanges(prevMap, snapshot) {
  if (!prevMap || typeof prevMap !== 'object') {
    return [];
  }

  const changes = [];
  for (const item of toSnapshotItems(snapshot)) {
    const prev = prevMap[item.key];
    if (!prev) continue;

    const prevStatusCode = clean(prev.statusCode);
    const prevStatusLabel = clean(prev.statusLabel);
    if (!prevStatusCode || prevStatusCode === 'unknown' || item.statusCode === 'unknown') {
      continue;
    }

    if (
      prevStatusCode !== item.statusCode ||
      prevStatusLabel.toLowerCase() !== item.statusLabel.toLowerCase()
    ) {
      changes.push({
        itemKey: item.key,
        kind: item.kind,
        name: item.name,
        prevStatusCode,
        prevStatusLabel,
        nextStatusCode: item.statusCode,
        nextStatusLabel: item.statusLabel,
      });
    }
  }

  return changes;
}

/**
 * Builds an order-independent deterministic deduplication key for a list of state changes.
 */
export function buildAdminOltChangeFingerprint(changes) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return '';
  }
  return changes
    .slice()
    .sort((a, b) => {
      const keyA = clean(a?.itemKey);
      const keyB = clean(b?.itemKey);
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    })
    .map((change) => {
      const itemKey = clean(change?.itemKey);
      const prev = clean(change?.prevStatusLabel) || clean(change?.prevStatusCode);
      const next = clean(change?.nextStatusLabel) || clean(change?.nextStatusCode);
      return `${itemKey}:${prev}->${next}`;
    })
    .join('|');
}
