import {
  CLOSED_GROUPS_STEP,
  DEFAULT_API_BASE,
  INITIAL_CLOSED_GROUPS,
} from '../config.js';
import {
  buildSignature,
  consolidateEvents,
  getLocalDateKey,
  getLocalMonthKey,
  isDateGroupExpanded,
  mergeRecords,
  normalizeRecord,
  reconcileSyncedRows,
  recordKey,
} from '../domain/records.js';
import {
  loadApiBaseUrl,
  loadCatalogs,
  loadCierresHistory,
  loadRows,
  migrateDatabaseStorage,
  saveApiBaseUrl,
  saveCatalogs,
  saveCierresHistory,
  saveRows,
} from '../services/storage.js';

function computeMaxDbId(rows) {
  let max = 0;
  for (const row of rows) {
    const dbId = Number(row?.dbId);
    if (Number.isInteger(dbId) && dbId > max) {
      max = dbId;
    }
  }
  return max;
}

function collectNewRows(rows) {
  const nuevas = [];
  rows.forEach((row) => {
    const key = recordKey(row);
    if (!store.vistos.has(key)) {
      store.vistos.add(key);
      if (!store.primera && !store.propios.has(key)) {
        nuevas.push(row);
      }
    }
  });
  store.primera = false;
  return nuevas;
}

function hasRowContentChanged(prevRowsByKey, rowsToCheck) {
  for (const row of rowsToCheck) {
    const prev = prevRowsByKey.get(recordKey(row));
    if (!prev || JSON.stringify(prev) !== JSON.stringify(row)) {
      return true;
    }
  }
  return false;
}

function persistIfChanged(prevRowsByKey, prevKeySeq, rowsToCheck) {
  const sig = buildSignature(store.rows);
  const nextKeySeq = store.rows.map(recordKey).join(',');
  const changed =
    sig !== store.lastSig ||
    nextKeySeq !== prevKeySeq ||
    hasRowContentChanged(prevRowsByKey, rowsToCheck);
  if (changed) {
    store.lastSig = sig;
    saveRows(store.rows);
  }
  return changed;
}

migrateDatabaseStorage();
const initialRows = loadRows().map(normalizeRecord);
const vistos = new Set(initialRows.map(recordKey));

export const store = {
  apiBaseUrl: loadApiBaseUrl(),
  catalogs: loadCatalogs(),
  capabilities: {},
  rows: initialRows,
  lastDbId: computeMaxDbId(initialRows),
  vistos,
  propios: new Set(),
  pendingKeys: new Set(),
  cierres: loadCierresHistory(),
  primera: initialRows.length === 0,
  filtro: '',
  liveMonth: getLocalMonthKey(),
  selCorr: null,
  editCorr: null,
  openClosedGroups: new Set(),
  closedTodayGroups: new Set(),
  lastSig: buildSignature(initialRows),
  maxGrupos: INITIAL_CLOSED_GROUPS,
};

export function getConsolidated() {
  return consolidateEvents(store.rows);
}

/**
 * Replaces cached rows using an authoritative full-list sync response.
 */
export function applySyncedRows(rawArray = []) {
  const incoming = (Array.isArray(rawArray) ? rawArray : []).map(normalizeRecord);
  const prevRowsByKey = new Map(store.rows.map((row) => [recordKey(row), row]));
  const prevKeySeq = store.rows.map(recordKey).join(',');
  const { rows: reconciled, remainingPendingKeys } = reconcileSyncedRows(
    store.rows,
    incoming,
    { pendingKeys: store.pendingKeys }
  );
  store.rows = reconciled;
  store.pendingKeys = remainingPendingKeys;
  store.lastDbId = computeMaxDbId(store.rows);

  const nuevas = collectNewRows(store.rows);
  const changed = persistIfChanged(prevRowsByKey, prevKeySeq, store.rows);

  return { nuevas, changed };
}

/**
 * Merges incremental rows returned after store.lastDbId and signals whether a full resync is needed.
 */
export function applyIncrementalRows({
  data = [],
  maxId = 0,
  totalCount = 0,
} = {}) {
  const rawList = Array.isArray(data) ? data : [];
  const numericMaxId = Number(maxId) || 0;
  const hasTotalCount = totalCount !== null && totalCount !== undefined;
  const numericTotalCount = hasTotalCount ? Number(totalCount) || 0 : null;
  const needsFullResync =
    numericMaxId < store.lastDbId ||
    (rawList.length === 0 && hasTotalCount && numericTotalCount !== store.rows.length);

  if (rawList.length === 0) {
    return { nuevas: [], changed: false, needsFullResync };
  }

  const incoming = rawList.map(normalizeRecord);
  const prevRowsByKey = new Map(store.rows.map((row) => [recordKey(row), row]));
  const prevKeySeq = store.rows.map(recordKey).join(',');

  incoming.forEach((row) => {
    store.pendingKeys.delete(recordKey(row));
  });

  store.rows = mergeRecords(store.rows, incoming);
  store.lastDbId = Math.max(store.lastDbId, numericMaxId, computeMaxDbId(incoming));

  const nuevas = collectNewRows(store.rows);
  const changed = persistIfChanged(prevRowsByKey, prevKeySeq, incoming);

  return { nuevas, changed, needsFullResync };
}

export function markOwnRecord(record) {
  store.propios.add(recordKey(record));
}

export function addLocalRecord(record) {
  const normalized = normalizeRecord(record);
  const key = recordKey(normalized);
  store.rows = mergeRecords(store.rows, [normalized]);
  store.vistos.add(key);
  if (normalized.dbId === null) {
    store.pendingKeys.add(key);
  }
  store.lastSig = buildSignature(store.rows);
  saveRows(store.rows);
  return normalized;
}

export function isDateGroupOpen(dateKey, today = getLocalDateKey()) {
  return isDateGroupExpanded(dateKey, {
    today,
    openDates: store.openClosedGroups,
    closedDates: store.closedTodayGroups,
  });
}

export function toggleDateGroup(dateKey, today = getLocalDateKey()) {
  const targetSet =
    dateKey === today ? store.closedTodayGroups : store.openClosedGroups;
  if (targetSet.has(dateKey)) {
    targetSet.delete(dateKey);
  } else {
    targetSet.add(dateKey);
  }
}

export function expandMoreGroups() {
  store.maxGrupos += CLOSED_GROUPS_STEP;
}

export function setFilter(estado) {
  store.filtro = estado;
}

export function setLiveMonth(monthKey) {
  store.liveMonth = typeof monthKey === 'string' ? monthKey.trim() : '';
  store.maxGrupos = INITIAL_CLOSED_GROUPS;
  return store.liveMonth;
}

/**
 * Replaces cached cierres JSON history in memory and localStorage.
 */
export function setCierres(items) {
  const list = Array.isArray(items) ? items.filter((item) => item && typeof item === 'object') : [];
  store.cierres = list;
  saveCierresHistory(list);
  return store.cierres;
}

/**
 * Prepends a cierre JSON entry, deduplicating by id or positive dbId.
 */
export function prependCierre(item) {
  if (!item || typeof item !== 'object') {
    return store.cierres;
  }
  const itemId = item.id !== undefined && item.id !== null ? String(item.id) : '';
  const itemDbId =
    item.dbId !== undefined && item.dbId !== null && item.dbId !== ''
      ? Number(item.dbId)
      : null;

  const filtered = store.cierres.filter((existing) => {
    if (!existing || typeof existing !== 'object') return false;
    if (itemId && existing.id !== undefined && String(existing.id) === itemId) {
      return false;
    }
    if (
      itemDbId !== null &&
      Number.isInteger(itemDbId) &&
      existing.dbId !== undefined &&
      existing.dbId !== null &&
      Number(existing.dbId) === itemDbId
    ) {
      return false;
    }
    return true;
  });

  store.cierres = [item, ...filtered];
  saveCierresHistory(store.cierres);
  return store.cierres;
}

/**
 * Updates cached catalogs ({ analistas, tiposFalla, equipos }) in memory and storage.
 */
export function setCatalogs(catalogs) {
  const next = {
    analistas: Array.isArray(catalogs?.analistas) ? [...catalogs.analistas] : [],
    tiposFalla: Array.isArray(catalogs?.tiposFalla) ? [...catalogs.tiposFalla] : [],
    equipos: Array.isArray(catalogs?.equipos) ? [...catalogs.equipos] : [],
  };
  store.catalogs = next;
  saveCatalogs(next);
  return next;
}

/**
 * Updates runtime API schema capabilities reported by GET /health.
 */
export function setCapabilities(capabilities) {
  store.capabilities =
    capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
      ? { ...capabilities }
      : {};
  return store.capabilities;
}

/**
 * Updates the REST API base URL, resetting cached row state when pointing to a different backend.
 */
export function setApiBaseUrl(url) {
  const nextApiBaseUrl =
    typeof url === 'string' ? url.trim() || DEFAULT_API_BASE : DEFAULT_API_BASE;
  if (nextApiBaseUrl !== store.apiBaseUrl) {
    store.rows = [];
    store.vistos = new Set();
    store.propios = new Set();
    store.pendingKeys = new Set();
    store.primera = true;
    store.lastDbId = 0;
    store.lastSig = buildSignature([]);
    store.cierres = [];
    saveRows([]);
    saveCierresHistory([]);
  }
  store.apiBaseUrl = nextApiBaseUrl;
  saveApiBaseUrl(store.apiBaseUrl);
}
