/**
 * Shared pure domain helpers for filtering AdminOLT and SmartOLT notifications
 * by superadmin-managed equipment/HUB/sectorial mute rules.
 */

export const NOTIFICATION_TARGET_SOURCES = Object.freeze(['adminolt', 'smartolt']);
export const NOTIFICATION_TARGET_KINDS = Object.freeze(['olt', 'hub', 'sectorial']);

const SOURCE_SET = new Set(NOTIFICATION_TARGET_SOURCES);
const KIND_SET = new Set(NOTIFICATION_TARGET_KINDS);
const LOS_KIND_SET = new Set(['los', 'partial_los']);

function clean(value) {
  return String(value ?? '').trim();
}

export function normalizeNotificationTargetSource(value) {
  const normalized = clean(value).toLowerCase();
  return SOURCE_SET.has(normalized) ? normalized : '';
}

export function normalizeNotificationTargetKind(value) {
  const normalized = clean(value).toLowerCase();
  if (normalized === 'onu') return 'hub';
  return KIND_SET.has(normalized) ? normalized : '';
}

export function inferNotificationTargetKind(source, itemKey) {
  const key = clean(itemKey).toLowerCase();
  if (!key) return '';
  if (key.startsWith('olt:')) return 'olt';
  if (key.startsWith('onu:') || key.startsWith('hub:')) return 'hub';
  if (key.startsWith('sectorial:')) return 'sectorial';
  if (source === 'adminolt' && key.startsWith('hub-')) return 'hub';
  return '';
}

export function normalizeNotificationTargetItemKey(source, rawKey, kind = '') {
  const cleanKey = clean(rawKey);
  if (!cleanKey) return '';
  const normalizedSource = normalizeNotificationTargetSource(source);
  const normalizedKind = normalizeNotificationTargetKind(kind);

  if (normalizedSource === 'adminolt' && normalizedKind === 'hub' && !cleanKey.startsWith('onu:')) {
    return `onu:${cleanKey}`;
  }
  if (normalizedSource === 'smartolt' && normalizedKind === 'hub' && !cleanKey.startsWith('hub:')) {
    return `hub:${cleanKey}`;
  }
  if (
    normalizedSource === 'smartolt' &&
    normalizedKind === 'sectorial' &&
    !cleanKey.startsWith('sectorial:')
  ) {
    return `sectorial:${cleanKey}`;
  }
  return cleanKey;
}

export function toMutedKeySet(mutedKeys) {
  const set = new Set();
  if (!mutedKeys) return set;
  const iterable = mutedKeys instanceof Set ? mutedKeys : Array.isArray(mutedKeys) ? mutedKeys : [];
  for (const key of iterable) {
    const normalized = clean(key);
    if (normalized) {
      set.add(normalized);
    }
  }
  return set;
}

export function extractSmartOltLosOltKey(change) {
  const kind = clean(change?.kind).toLowerCase();
  if (!LOS_KIND_SET.has(kind)) {
    return '';
  }

  const rawOltId = change?.oltId;
  if (rawOltId !== null && rawOltId !== undefined && clean(rawOltId) !== '') {
    const num = Number(rawOltId);
    if (Number.isFinite(num) && Math.trunc(num) > 0) {
      return `olt:${Math.trunc(num)}`;
    }
  }

  const itemKey = clean(change?.itemKey);
  const match = itemKey.match(/^(?:partial_los|los):(\d+):/i);
  if (match) {
    const parsedId = Number.parseInt(match[1], 10);
    if (Number.isInteger(parsedId) && parsedId > 0) {
      return `olt:${parsedId}`;
    }
  }

  return '';
}

export function isAdminOltChangeMuted(change, mutedKeys) {
  const mutedSet = mutedKeys instanceof Set ? mutedKeys : toMutedKeySet(mutedKeys);
  if (mutedSet.size === 0) return false;
  const itemKey = clean(change?.itemKey);
  return itemKey !== '' && mutedSet.has(itemKey);
}

export function filterAllowedAdminOltChanges(changes = [], mutedKeys = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return [];
  }
  const mutedSet = mutedKeys instanceof Set ? mutedKeys : toMutedKeySet(mutedKeys);
  if (mutedSet.size === 0) {
    return changes.slice();
  }
  return changes.filter((change) => !isAdminOltChangeMuted(change, mutedSet));
}

export function isSmartOltChangeMuted(change, mutedKeys) {
  const mutedSet = mutedKeys instanceof Set ? mutedKeys : toMutedKeySet(mutedKeys);
  if (mutedSet.size === 0) return false;

  const itemKey = clean(change?.itemKey);
  if (itemKey !== '' && mutedSet.has(itemKey)) {
    return true;
  }

  const losOltKey = extractSmartOltLosOltKey(change);
  if (losOltKey !== '' && mutedSet.has(losOltKey)) {
    return true;
  }

  return false;
}

export function filterAllowedSmartOltChanges(changes = [], mutedKeys = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return [];
  }
  const mutedSet = mutedKeys instanceof Set ? mutedKeys : toMutedKeySet(mutedKeys);
  if (mutedSet.size === 0) {
    return changes.slice();
  }
  return changes.filter((change) => !isSmartOltChangeMuted(change, mutedSet));
}
