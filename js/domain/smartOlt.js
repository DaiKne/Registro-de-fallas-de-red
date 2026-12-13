/**
 * Fallback OLT catalog mapping known SmartOLT OLT IDs to canonical names.
 */
export const SMARTOLT_OLT_FALLBACK_NAMES = Object.freeze({
  202: 'OLT-HUAWEI-CARUPANO(Wavered)',
  207: 'OLT-HUAWEI-MARIÑO-BLUESKY(Wave)',
  208: 'OLT-HUAWEI-ANTOLIN-VISTA-HERMOSA(Wave)',
  233: 'OLT-HUAWEI-MGTA-ARISMENDI(Wave)',
  257: 'OLT-HUAWEI-GARCIA-VILLAROSA(Wave)',
  267: 'OLT-HUAWEI-MARIÑO-BLUESKY-II(Wave)',
  270: 'OLT-HUAWEI-MARGARITA-TUBORES(Wave)',
  271: 'OLT-HUAWEI-CARUPANO-II Wave',
  282: 'OLT2-VSOL-R2-ZONA1',
});

function createInfraTarget(key, displayName, matchTokens, excludeTokens = []) {
  return Object.freeze({
    key,
    displayName,
    matchTokens: Object.freeze(matchTokens.slice()),
    excludeTokens: Object.freeze(excludeTokens.slice()),
  });
}

/**
 * The 11 monitored SmartOLT HUB ONUs in exact display order.
 */
export const MONITORED_SMARTOLT_HUBS = Object.freeze([
  createInfraTarget(
    'hub-punta-de-piedras-corpoelec',
    'HUB-PUNTA-DE-PIEDRAS-CORPOELEC',
    ['HUB-PUNTA-DE-PIEDRAS-CORPOELEC']
  ),
  createInfraTarget(
    'hub-vista-hermosa-corpoelec',
    'HUB-VISTA-HERMOSA-CORPOELEC',
    ['HUB VISTA HERMOSA CORPOELEC']
  ),
  createInfraTarget(
    'hub-punta-de-piedras',
    'HUB-PUNTA-DE-PIEDRAS',
    ['HUB-PUNTA-DE-PIEDRAS'],
    ['CORPOELEC']
  ),
  createInfraTarget(
    'hub-vista-hermosa',
    'HUB-VISTA-HERMOSA',
    ['HUB VISTA HERMOSA'],
    ['CORPOELEC']
  ),
  createInfraTarget('hub-carupano', 'HUB-CARUPANO', ['HUB-CARUPANO'], ['CORPOELEC']),
  createInfraTarget(
    'hub-villa-rosa-corpoelec',
    'HUB-VILLA-ROSA-CORPOELEC',
    ['HUB-VILLA-ROSA-CORPOELEC']
  ),
  createInfraTarget(
    'hub-carupano-corpoelec',
    'HUB-CARUPANO-CORPOELEC',
    ['HUB-CARUPANO-CORPOELEC']
  ),
  createInfraTarget('hub-villa-rosa', 'HUB-VILLA-ROSA', ['HUB-VILLA-ROSA'], ['CORPOELEC']),
  createInfraTarget(
    'hub-atamo-corpoelec',
    'HUB-ATAMO-CORPOELEC',
    ['HUB-ATAMO-CORPOELEC']
  ),
  createInfraTarget(
    'hub-atamo-arismendi',
    'HUB-ATAMO-ARISMENDI',
    ['HUB-ATAMO-ARISMENDI']
  ),
  createInfraTarget('hub-bluesky', 'HUB-BLUESKY', ['HUB-BLUESKY']),
]);

/**
 * The 4 monitored SmartOLT Sectoriales in exact display order.
 */
export const MONITORED_SMARTOLT_SECTORIALES = Object.freeze([
  createInfraTarget('nodo-casa-alta', 'NODO-CASA-ALTA', ['NODO-CASA-ALTA']),
  createInfraTarget('nodo-espartacus', 'NODO ESPARTACUS', ['NODO ESPARTACUS']),
  createInfraTarget('nodo-spartasuites', 'NODO SPARTASUITES', ['NODO SPARTASUITES']),
  createInfraTarget('nodo-riomar', 'NODO RIOMAR', ['NODO RIOMAR']),
]);

const HTML_ENTITY_MAP = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
});

function clean(value) {
  return String(value ?? '').trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeHtmlEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return Object.prototype.hasOwnProperty.call(HTML_ENTITY_MAP, entity)
      ? HTML_ENTITY_MAP[entity]
      : full;
  });
}

/**
 * Strips style/script blocks and HTML tags, decodes common entities and unicode escapes, and collapses whitespace.
 */
export function stripHtmlAndDecode(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  const withUnicode = String(raw).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
  const withoutBlocks = withUnicode
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  const withoutTags = withoutBlocks.replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

/**
 * Normalizes an infrastructure name for token matching (uppercase, accent-free, single-space separators).
 */
export function normalizeInfraToken(name) {
  return stripHtmlAndDecode(name)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function containsTokenPhrase(normalizedText, normalizedToken) {
  if (!normalizedText || !normalizedToken) {
    return false;
  }
  const pattern = new RegExp(`(?:^| )${escapeRegExp(normalizedToken)}(?: |$)`);
  return pattern.test(normalizedText);
}

/**
 * Matches a raw SmartOLT ONU/infrastructure name against monitored targets with segment boundaries and exclusions.
 */
export function matchMonitoredInfra(rawName, targets) {
  const normalizedName = normalizeInfraToken(rawName);
  if (!normalizedName || !Array.isArray(targets) || targets.length === 0) {
    return null;
  }

  for (const target of targets) {
    if (!target || typeof target !== 'object') continue;
    const excludes = Array.isArray(target.excludeTokens) ? target.excludeTokens : [];
    const excluded = excludes.some((token) =>
      containsTokenPhrase(normalizedName, normalizeInfraToken(token))
    );
    if (excluded) continue;

    const tokens =
      Array.isArray(target.matchTokens) && target.matchTokens.length > 0
        ? target.matchTokens
        : [target.displayName];

    const matched = tokens.some((token) =>
      containsTokenPhrase(normalizedName, normalizeInfraToken(token))
    );
    if (matched) {
      return target;
    }
  }

  return null;
}

function resolveOltName(oltId, rawName) {
  const stripped = stripHtmlAndDecode(rawName).replace(/^\d+\s*-\s*/, '').trim();
  const fallback = SMARTOLT_OLT_FALLBACK_NAMES[oltId] || '';
  if (!stripped) {
    return fallback;
  }
  if (fallback && fallback.startsWith(stripped) && stripped.length < fallback.length) {
    return fallback;
  }
  return stripped;
}

/**
 * Extracts OLT ID -> clean name dictionary from SmartOLT dashboard navigation links.
 */
export function parseOltNamesFromDashboardHtml(html) {
  const result = {};
  const source = String(html ?? '');
  if (!source) return result;

  const anchorRegex =
    /<a\b[^>]*href\s*=\s*["'][^"']*[?&](?:amp;)?olt_id=(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(source)) !== null) {
    const oltId = Number(match[1]);
    if (!Number.isFinite(oltId) || oltId <= 0) continue;
    const withoutBadges = match[2].replace(
      /<span\b[^>]*class\s*=\s*["'][^"']*badge[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
      ' '
    );
    const name = resolveOltName(oltId, withoutBadges);
    if (name) {
      result[oltId] = name;
    }
  }
  return result;
}

/**
 * Inspects /dashboard/get_outage_pons/ HTML to identify active outage/degradation sections and counts.
 */
export function parseOutageSummarySections(html) {
  const source = String(html ?? '');
  if (!source) {
    return { activeSections: [], hasLazyDegradation: false, counts: {} };
  }

  const markers = [];
  const sectionRegex = /data-section\s*=\s*["'](vip|partial_los|los|power|offline)["']/gi;
  let m;
  while ((m = sectionRegex.exec(source)) !== null) {
    const startIdx = source.lastIndexOf('<', m.index);
    markers.push({
      section: m[1].toLowerCase(),
      start: startIdx >= 0 ? startIdx : m.index,
    });
  }

  const degRegex = /class\s*=\s*["'][^"']*pon-signal-degradation-section[^"']*["']/gi;
  while ((m = degRegex.exec(source)) !== null) {
    const startIdx = source.lastIndexOf('<', m.index);
    markers.push({
      section: 'degradation',
      start: startIdx >= 0 ? startIdx : m.index,
    });
  }

  markers.sort((a, b) => a.start - b.start);

  const activeSections = [];
  const counts = {};
  let hasLazyDegradation = false;

  for (let i = 0; i < markers.length; i += 1) {
    const current = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].start : source.length;
    const slice = source.slice(current.start, nextStart);

    const lazyMatch = slice.match(/data-lazy-src\s*=\s*["']([^"']+)["']/i);
    const hasLazySrc = Boolean(lazyMatch);

    const statsMatch = slice.match(
      /class\s*=\s*["'][^"']*pon-outage-section__stats[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|span|p)>/i
    );
    if (statsMatch) {
      const countText = stripHtmlAndDecode(statsMatch[1]);
      if (countText) {
        counts[current.section] = countText;
      }
    }

    if (current.section === 'degradation') {
      const isClear =
        /pon-signal-no-variation/i.test(slice) ||
        /las\s+se[ñn]ales\s+[oó]pticas\s+son\s+estables/i.test(stripHtmlAndDecode(slice));
      if (hasLazySrc && !isClear) {
        hasLazyDegradation = true;
        if (!activeSections.includes('degradation')) {
          activeSections.push('degradation');
        }
      }
    } else {
      const isClear = /pon-outage-section__stats--clear/i.test(slice);
      if (hasLazySrc && !isClear && !activeSections.includes(current.section)) {
        activeSections.push(current.section);
      }
    }
  }

  return { activeSections, hasLazyDegradation, counts };
}

function toNullableInt(value) {
  if (value === null || value === undefined || clean(value) === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : null;
}

function toNullableNumber(value) {
  if (value === null || value === undefined || clean(value) === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNonNegativeInt(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : 0;
}

function extractPonIslandEntries(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return [];
  for (const candidateKey of ['items', 'pons', 'data', 'rows']) {
    if (Array.isArray(parsed[candidateKey])) {
      return parsed[candidateKey];
    }
  }
  const flattened = [];
  for (const val of Object.values(parsed)) {
    if (Array.isArray(val)) {
      flattened.push(...val);
    }
  }
  return flattened;
}

function normalizePonIslandItem(sectionKey, item) {
  if (!item || typeof item !== 'object') return null;
  const oltId = toNonNegativeInt(item.oltId ?? item.olt_id ?? item.olt);
  const board = stripHtmlAndDecode(item.board ?? item.slot ?? '');
  const port = stripHtmlAndDecode(item.port ?? item.pon ?? '');
  const rawOltName = item.oltName ?? item.olt_name ?? '';
  const oltName = resolveOltName(oltId, rawOltName);
  const rawVips = Array.isArray(item.vips ?? item.vip_onus) ? item.vips ?? item.vip_onus : [];
  const vips = rawVips
    .map((v) => stripHtmlAndDecode(typeof v === 'object' && v ? v.name ?? v.label ?? '' : v))
    .filter(Boolean);

  return {
    key: clean(item.key) || `${oltId}:${board}:${port}`,
    section: clean(sectionKey),
    oltId,
    oltName,
    board,
    port,
    zoneName: stripHtmlAndDecode(item.zoneName ?? item.zone_name ?? item.zone ?? item.description ?? ''),
    totalOnus: toNonNegativeInt(item.totalOnus ?? item.total_onus ?? item.total),
    affectedOnus: toNullableInt(item.affectedOnus ?? item.affected_onus ?? item.down_onus ?? item.affected),
    affectedPercent: toNullableNumber(item.affectedPercent ?? item.affected_percent ?? item.percent),
    sinceEpoch: toNullableNumber(item.sinceEpoch ?? item.since_epoch ?? item.timestamp),
    sinceLabel: stripHtmlAndDecode(item.sinceLabel ?? item.since_label ?? item.since ?? ''),
    sinceTitle: stripHtmlAndDecode(item.sinceTitle ?? item.since_title ?? item.since_date ?? ''),
    vips,
  };
}

/**
 * Parses <script type="application/json" class="pon-island"> blocks from a SmartOLT outage section fragment.
 */
export function parsePonIslandSectionHtml(sectionKey, html) {
  const source = String(html ?? '');
  if (!source) return [];

  const scriptRegex =
    /<script\b(?=[^>]*\btype\s*=\s*["']application\/json["'])(?=[^>]*\bclass\s*=\s*["'][^"']*pon-island[^"']*["'])[^>]*>([\s\S]*?)<\/script>/gi;
  const items = [];
  let match;
  while ((match = scriptRegex.exec(source)) !== null) {
    const rawJson = match[1].trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      for (const entry of extractPonIslandEntries(parsed)) {
        const normalized = normalizePonIslandItem(sectionKey, entry);
        if (normalized) {
          items.push(normalized);
        }
      }
    } catch {
      // Ignore malformed JSON islands gracefully
    }
  }
  return items;
}

function extractTableCells(rowHtml) {
  const cells = [];
  const tdRegex = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
  let m;
  while ((m = tdRegex.exec(rowHtml)) !== null) {
    cells.push({ attrs: m[1] || '', html: m[2] || '' });
  }
  return cells;
}

function classifyOutageStatus(cellHtml) {
  const plain = stripHtmlAndDecode(cellHtml).toLowerCase();
  if (/fa-plug|#0064c8/i.test(cellHtml) || /fallo de energ|power/i.test(plain)) {
    return 'power_fail';
  }
  if (/fa-chain-broken|text-red/i.test(cellHtml) || /\blos\b|p[eé]rdida de se[ñn]al/i.test(plain)) {
    return 'los';
  }
  if (/fa-ban|text-purple/i.test(cellHtml) || /disabled|deshabilit/i.test(plain)) {
    return 'disabled';
  }
  if (/fa-exclamation|offline/i.test(cellHtml) || /offline|sin conexi[oó]n|desconect/i.test(plain)) {
    return 'offline';
  }
  if (/fa-globe|text-green/i.test(cellHtml) || /^online$/i.test(plain)) {
    return 'online';
  }
  return 'unknown';
}

function parseOltDiagnosticsCell(cellHtml) {
  const diagMatch = cellHtml.match(
    /<a\b[^>]*href\s*=\s*["'][^"']*olt_id=(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i
  );
  const hrefMatch = cellHtml.match(/href\s*=\s*["']([^"']+)["']/i);
  const href = hrefMatch ? decodeHtmlEntities(hrefMatch[1]) : '';

  const oltIdParam = href.match(/[?&]olt_id=(\d+)/i);
  const boardParam = href.match(/[?&]board=([^&]+)/i);
  const portParam = href.match(/[?&]port=([^&]+)/i);

  let board = boardParam ? stripHtmlAndDecode(boardParam[1]) : '';
  let port = portParam ? stripHtmlAndDecode(portParam[1]) : '';
  if ((!board || !port) && diagMatch) {
    const parts = stripHtmlAndDecode(diagMatch[2]).split('/');
    if (parts.length >= 2) {
      board = board || clean(parts[0]);
      port = port || clean(parts[1]);
    }
  }

  const withoutAnchor = cellHtml.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ');
  const prefixIdMatch = stripHtmlAndDecode(withoutAnchor).match(/^(\d+)\s*-/);
  const oltId = oltIdParam
    ? Number(oltIdParam[1])
    : prefixIdMatch
      ? Number(prefixIdMatch[1])
      : 0;

  return {
    oltId: Number.isFinite(oltId) ? oltId : 0,
    oltName: resolveOltName(oltId, withoutAnchor),
    board,
    port,
  };
}

/**
 * Parses pon-vip-down-table rows from /dashboard/get_outage_section/vip, stripping serial numbers.
 */
export function parseVipAffectedHtml(html) {
  const source = String(html ?? '');
  if (!source) return [];

  const tableMatch = source.match(
    /<table\b[^>]*class\s*=\s*["'][^"']*pon-vip-down-table[^"']*["'][^>]*>([\s\S]*?)<\/table>/i
  );
  const scope = tableMatch ? tableMatch[1] : source;
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const items = [];
  let rowMatch;

  while ((rowMatch = rowRegex.exec(scope)) !== null) {
    const cells = extractTableCells(rowMatch[1]);
    if (cells.length < 2) continue;

    const col0 = cells[0].html;
    const dataIdMatch = col0.match(/data-onu-id\s*=\s*["'](\d+)["']/i);
    const linkMatch = col0.match(
      /<a\b[^>]*href\s*=\s*["'][^"']*\/onu\/view\/(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i
    );
    const onuId = dataIdMatch
      ? Number(dataIdMatch[1])
      : linkMatch
        ? Number(linkMatch[1])
        : null;

    const rawName = linkMatch
      ? linkMatch[2]
      : col0.replace(/<span\b[^>]*class\s*=\s*["'][^"']*text-muted[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, ' ');
    const name = stripHtmlAndDecode(rawName);
    if (!name && !onuId) continue;

    const col1 = cells[1].html;
    const statusCode = classifyOutageStatus(col1);
    const sinceMatch = col1.match(
      /<span\b([^>]*)class\s*=\s*["'][^"']*text-muted[^"']*["']([^>]*)>([\s\S]*?)<\/span>/i
    );
    let sinceLabel = '';
    let sinceTitle = '';
    if (sinceMatch) {
      const spanAttrs = `${sinceMatch[1]} ${sinceMatch[2]}`;
      const titleMatch = spanAttrs.match(/title\s*=\s*["']([^"']*)["']/i);
      sinceTitle = titleMatch ? stripHtmlAndDecode(titleMatch[1]) : '';
      sinceLabel = stripHtmlAndDecode(sinceMatch[3]);
    }
    const statusLabelHtml = col1.replace(
      /<span\b[^>]*class\s*=\s*["'][^"']*text-muted[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
      ' '
    );
    const statusLabel = stripHtmlAndDecode(statusLabelHtml);

    const oltInfo = cells[2]
      ? parseOltDiagnosticsCell(cells[2].html)
      : { oltId: 0, oltName: '', board: '', port: '' };

    items.push({
      key: onuId ? `onu:${onuId}` : `vip:${normalizeInfraToken(name) || items.length}`,
      onuId: Number.isFinite(onuId) ? onuId : null,
      name,
      statusCode,
      statusLabel,
      sinceLabel,
      sinceTitle,
      oltId: oltInfo.oltId,
      oltName: oltInfo.oltName,
      board: oltInfo.board,
      port: oltInfo.port,
    });
  }

  return items;
}

/**
 * Parses optical signal degradation/variation HTML; returns [] when signals are stable.
 */
export function parseSignalVariationsHtml(html) {
  const source = String(html ?? '');
  if (!source) return [];
  if (
    /pon-signal-no-variation/i.test(source) ||
    /las\s+se[ñn]ales\s+[oó]pticas\s+son\s+estables/i.test(stripHtmlAndDecode(source))
  ) {
    return [];
  }

  const islandItems = parsePonIslandSectionHtml('degradation', source);
  if (islandItems.length > 0) {
    return islandItems.map((item, idx) => ({
      key: item.key || `sig:${idx}`,
      onuId: null,
      name: item.zoneName || item.oltName,
      oltId: item.oltId,
      oltName: item.oltName,
      board: item.board,
      port: item.port,
      detail: item.affectedOnus !== null ? `${item.affectedOnus} afectadas` : '',
      sinceLabel: item.sinceLabel,
    }));
  }

  const rows = [];
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(source)) !== null) {
    const cells = extractTableCells(rowMatch[1]);
    if (cells.length === 0) continue;

    const fullRowHtml = rowMatch[1];
    const idMatch = fullRowHtml.match(/(?:data-onu-id\s*=\s*["']|\/onu\/view\/)(\d+)/i);
    const onuId = idMatch ? Number(idMatch[1]) : null;
    const oltInfo = cells[1]
      ? parseOltDiagnosticsCell(cells[1].html)
      : { oltId: 0, oltName: '', board: '', port: '' };

    const linkMatch = cells[0].html.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
    const name = stripHtmlAndDecode(linkMatch ? linkMatch[1] : cells[0].html);
    const detail = cells[2] ? stripHtmlAndDecode(cells[2].html) : '';
    const sinceLabel = cells[3] ? stripHtmlAndDecode(cells[3].html) : '';

    const key = onuId
      ? `onu:${onuId}`
      : oltInfo.oltId && oltInfo.board !== '' && oltInfo.port !== ''
        ? `${oltInfo.oltId}:${oltInfo.board}:${oltInfo.port}`
        : `sig:${rows.length}`;

    rows.push({
      key,
      onuId: Number.isFinite(onuId) ? onuId : null,
      name,
      oltId: oltInfo.oltId,
      oltName: oltInfo.oltName,
      board: oltInfo.board,
      port: oltInfo.port,
      detail,
      sinceLabel,
    });
  }
  return rows;
}

function parseConfiguredStatus(cellHtml) {
  const code = classifyOutageStatus(cellHtml);
  if (code === 'online') return { statusCode: 'online', statusLabel: 'Online' };
  if (code === 'power_fail') return { statusCode: 'power_fail', statusLabel: 'Power fail' };
  if (code === 'los') return { statusCode: 'los', statusLabel: 'LOS' };
  if (code === 'disabled') return { statusCode: 'disabled', statusLabel: 'Disabled' };
  if (code === 'offline') return { statusCode: 'offline', statusLabel: 'Offline' };
  return { statusCode: 'unknown', statusLabel: 'Desconocido' };
}

function extractConfiguredOltAndPon(cellHtml) {
  const smallMatch = cellHtml.match(/<small\b[^>]*>([\s\S]*?)<\/small>/i);
  const rawOlt = smallMatch ? stripHtmlAndDecode(smallMatch[1]) : '';
  const idMatch = rawOlt.match(/^(\d+)\s*-/);
  const oltId = idMatch ? Number(idMatch[1]) : 0;
  const oltName = rawOlt ? resolveOltName(oltId, rawOlt) : '';

  const withoutHeaderDiv = cellHtml.replace(/<div\b[^>]*>[\s\S]*?<\/div>/gi, ' ');
  const ponMatch = stripHtmlAndDecode(withoutHeaderDiv).match(
    /(?:gpon|epon)-onu_[0-9/]+(?::\d+)?|[0-9]+(?:\/[0-9]+)+(?::\d+)?/i
  );
  const ponPort = ponMatch ? ponMatch[0] : stripHtmlAndDecode(withoutHeaderDiv);
  return { oltName, ponPort };
}

function extractSignals(cellHtml) {
  const divMatches = [];
  const divRegex = /<div\b[^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = divRegex.exec(cellHtml)) !== null) {
    divMatches.push(stripHtmlAndDecode(m[1]));
  }
  return {
    signalRx1490: divMatches[0] || '',
    signalRx1310: divMatches[1] || '',
  };
}

function extractAuthDate(cellHtml) {
  const changeAttr = cellHtml.match(/data-status-change\s*=\s*["']([^"']*)["']/i);
  const titleAttr = cellHtml.match(/title\s*=\s*["']([^"']*)["']/i);
  return {
    lastStatusChange: changeAttr ? stripHtmlAndDecode(changeAttr[1]) : '',
    lastStatusChangeAgo: titleAttr ? stripHtmlAndDecode(titleAttr[1]) : '',
  };
}

/**
 * Parses /onu/get_configured_list rows and maps them into exact target order, dropping serial numbers.
 */
export function parseConfiguredOnuRowsHtml(html, targets, kind) {
  const safeTargets = Array.isArray(targets) ? targets : [];
  const source = String(html ?? '');
  const matchedByKey = new Map();

  if (source && safeTargets.length > 0) {
    const rowRegex =
      /<tr\b[^>]*class\s*=\s*["'][^"']*valign-center[^"']*["'][^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(source)) !== null) {
      const cells = extractTableCells(rowMatch[1]);
      if (cells.length === 0) continue;

      const statusCell = cells.find((c) => /id\s*=\s*["']status_onu_\d+["']/i.test(c.attrs));
      const nameCell = cells.find((c) =>
        /class\s*=\s*["'][^"']*onu-list-name-col[^"']*["']/i.test(c.attrs)
      );
      const signalCell = cells.find((c) => /id\s*=\s*["']signal_onu_\d+["']/i.test(c.attrs));
      const authDateCell = cells.find(
        (c) =>
          /class\s*=\s*["'][^"']*auth-date[^"']*["']/i.test(c.attrs) ||
          /configured-date-change/i.test(c.html)
      );
      const oltCell = cells.find(
        (c) =>
          /(?:gpon|epon)-onu_/i.test(c.html) ||
          /<small\b[^>]*>\s*\d+\s*-/i.test(c.html)
      );

      if (!nameCell) continue;

      const copyAttr = nameCell.html.match(
        /class\s*=\s*["'][^"']*onu-list-name-text[^"']*["'][^>]*data-copy\s*=\s*["']([^"']*)["']/i
      );
      const nameTextMatch = nameCell.html.match(
        /class\s*=\s*["'][^"']*onu-list-name-text[^"']*["'][^>]*>([\s\S]*?)<\/span>/i
      );
      const sourceName = stripHtmlAndDecode(
        copyAttr ? copyAttr[1] : nameTextMatch ? nameTextMatch[1] : nameCell.html
      );

      const target = matchMonitoredInfra(sourceName, safeTargets);
      if (!target || matchedByKey.has(target.key)) continue;

      const idSource = `${statusCell?.attrs || ''} ${signalCell?.attrs || ''} ${rowMatch[1]}`;
      const idMatch = idSource.match(/(?:status_onu_|signal_onu_|\/onu\/view\/)(\d+)/i);
      const onuId = idMatch ? Number(idMatch[1]) : null;
      const status = statusCell
        ? parseConfiguredStatus(statusCell.html)
        : { statusCode: 'unknown', statusLabel: 'Desconocido' };
      const olt = oltCell
        ? extractConfiguredOltAndPon(oltCell.html)
        : { oltName: '', ponPort: '' };
      const signals = signalCell
        ? extractSignals(signalCell.html)
        : { signalRx1490: '', signalRx1310: '' };
      const dates = authDateCell
        ? extractAuthDate(authDateCell.html)
        : { lastStatusChange: '', lastStatusChangeAgo: '' };

      matchedByKey.set(target.key, {
        key: target.key,
        kind: clean(kind),
        displayName: target.displayName,
        sourceName,
        onuId: Number.isFinite(onuId) ? onuId : null,
        statusCode: status.statusCode,
        statusLabel: status.statusLabel,
        oltName: olt.oltName,
        ponPort: olt.ponPort,
        signalRx1490: signals.signalRx1490,
        signalRx1310: signals.signalRx1310,
        lastStatusChange: dates.lastStatusChange,
        lastStatusChangeAgo: dates.lastStatusChangeAgo,
        isVip: /onu-list-vip-star/i.test(nameCell.html),
      });
    }
  }

  return safeTargets.map((target) => {
    const existing = matchedByKey.get(target.key);
    if (existing) return existing;
    return {
      key: target.key,
      kind: clean(kind),
      displayName: target.displayName,
      sourceName: '',
      onuId: null,
      statusCode: 'unknown',
      statusLabel: 'No encontrado',
      oltName: '',
      ponPort: '',
      signalRx1490: '',
      signalRx1310: '',
      lastStatusChange: '',
      lastStatusChangeAgo: '',
      isVip: false,
    };
  });
}

function ponPortKey(item) {
  const oltId = Number(item?.oltId);
  const board = clean(item?.board);
  const port = clean(item?.port);
  if (!Number.isFinite(oltId) || oltId <= 0 || !board || !port) {
    return '';
  }
  return `${oltId}:${board}:${port}`;
}

function vipMatchesInfraEntry(vip, entry, targetCatalog) {
  if (!entry || typeof entry !== 'object') return false;
  if (vip.onuId !== null && entry.onuId !== null && Number(vip.onuId) === Number(entry.onuId)) {
    return true;
  }
  const vipToken = normalizeInfraToken(vip.name);
  if (!vipToken) return false;

  const sourceToken = normalizeInfraToken(entry.sourceName);
  const displayToken = normalizeInfraToken(entry.displayName);
  if (sourceToken && vipToken === sourceToken) return true;
  if (displayToken && (vipToken === displayToken || containsTokenPhrase(vipToken, displayToken))) {
    return true;
  }

  if (entry.key && Array.isArray(targetCatalog)) {
    const matchedTarget = matchMonitoredInfra(vip.name, targetCatalog);
    if (matchedTarget && matchedTarget.key === entry.key) {
      return true;
    }
  }
  return false;
}

/**
 * Removes VIP entries already represented in outage sections, signal variations, HUBs, or Sectoriales.
 */
export function deduplicateVipAffected({
  vipAffected = [],
  signalVariations = [],
  partialLos = [],
  fullLos = [],
  powerFail = [],
  offline = [],
  hubs = [],
  sectoriales = [],
} = {}) {
  const safeVips = Array.isArray(vipAffected) ? vipAffected : [];
  const outageSections = [
    ...(Array.isArray(partialLos) ? partialLos : []),
    ...(Array.isArray(fullLos) ? fullLos : []),
    ...(Array.isArray(powerFail) ? powerFail : []),
    ...(Array.isArray(offline) ? offline : []),
  ];
  const safeSigVars = Array.isArray(signalVariations) ? signalVariations : [];
  const safeHubs = Array.isArray(hubs) ? hubs : [];
  const safeSectoriales = Array.isArray(sectoriales) ? sectoriales : [];

  const outagePonPorts = new Set();
  const outageVipNames = new Set();

  for (const item of outageSections) {
    const portKey = ponPortKey(item);
    if (portKey) outagePonPorts.add(portKey);
    if (Array.isArray(item?.vips)) {
      for (const v of item.vips) {
        const token = normalizeInfraToken(v);
        if (token) outageVipNames.add(token);
      }
    }
  }

  const sigOnuIds = new Set();
  const sigNames = new Set();
  for (const item of safeSigVars) {
    const hasOnuId =
      item?.onuId !== null && item?.onuId !== undefined && Number.isFinite(Number(item.onuId));
    const portKey = ponPortKey(item);
    if (!hasOnuId && portKey) {
      outagePonPorts.add(portKey);
    }
    if (hasOnuId) {
      sigOnuIds.add(Number(item.onuId));
    }
    const token = normalizeInfraToken(item?.name);
    if (token) sigNames.add(token);
  }

  const filtered = [];
  for (const vip of safeVips) {
    if (!vip || typeof vip !== 'object') continue;
    const vipOnuId =
      vip.onuId !== null && vip.onuId !== undefined && Number.isFinite(Number(vip.onuId))
        ? Number(vip.onuId)
        : null;
    const vipToken = normalizeInfraToken(vip.name);
    const vipPortKey = ponPortKey(vip);

    let duplicated = false;
    if (vipPortKey && outagePonPorts.has(vipPortKey)) {
      duplicated = true;
    } else if (vipToken && outageVipNames.has(vipToken)) {
      duplicated = true;
    } else if (vipOnuId !== null && sigOnuIds.has(vipOnuId)) {
      duplicated = true;
    } else if (vipToken && sigNames.has(vipToken)) {
      duplicated = true;
    } else if (safeHubs.some((hub) => vipMatchesInfraEntry(vip, hub, MONITORED_SMARTOLT_HUBS))) {
      duplicated = true;
    } else if (
      safeSectoriales.some((sec) =>
        vipMatchesInfraEntry(vip, sec, MONITORED_SMARTOLT_SECTORIALES)
      )
    ) {
      duplicated = true;
    }

    if (!duplicated) {
      filtered.push(vip);
    }
  }

  return {
    vipAffected: filtered,
    hiddenVipCount: safeVips.length - filtered.length,
  };
}

function sanitizeOltEntry(raw) {
  const id = toNonNegativeInt(raw?.id);
  const name = resolveOltName(id, raw?.name);
  const statusCode = clean(raw?.statusCode).toLowerCase() || 'unknown';
  const statusLabel =
    stripHtmlAndDecode(raw?.statusLabel) ||
    (statusCode === 'online' ? 'Online' : statusCode === 'offline' ? 'Offline' : 'Desconocido');
  return {
    id,
    key: clean(raw?.key) || `olt:${id}`,
    name,
    statusCode,
    statusLabel,
    totalOnus: toNonNegativeInt(raw?.totalOnus),
    uptime: stripHtmlAndDecode(raw?.uptime),
  };
}

function sanitizeInfraEntry(raw, kind) {
  const statusCode = clean(raw?.statusCode).toLowerCase() || 'unknown';
  return {
    key: clean(raw?.key),
    kind: clean(raw?.kind) || kind,
    displayName: stripHtmlAndDecode(raw?.displayName),
    sourceName: stripHtmlAndDecode(raw?.sourceName),
    onuId: toNullableInt(raw?.onuId),
    statusCode,
    statusLabel: stripHtmlAndDecode(raw?.statusLabel) || 'Desconocido',
    oltName: stripHtmlAndDecode(raw?.oltName),
    ponPort: stripHtmlAndDecode(raw?.ponPort),
    signalRx1490: stripHtmlAndDecode(raw?.signalRx1490),
    signalRx1310: stripHtmlAndDecode(raw?.signalRx1310),
    lastStatusChange: stripHtmlAndDecode(raw?.lastStatusChange),
    lastStatusChangeAgo: stripHtmlAndDecode(raw?.lastStatusChangeAgo),
    isVip: Boolean(raw?.isVip),
  };
}

function sanitizeVipEntry(raw) {
  const onuId = toNullableInt(raw?.onuId);
  const oltId = toNonNegativeInt(raw?.oltId);
  const name = stripHtmlAndDecode(raw?.name);
  return {
    key: clean(raw?.key) || (onuId ? `onu:${onuId}` : `vip:${normalizeInfraToken(name)}`),
    onuId,
    name,
    statusCode: clean(raw?.statusCode).toLowerCase() || 'unknown',
    statusLabel: stripHtmlAndDecode(raw?.statusLabel),
    sinceLabel: stripHtmlAndDecode(raw?.sinceLabel),
    sinceTitle: stripHtmlAndDecode(raw?.sinceTitle),
    oltId,
    oltName: resolveOltName(oltId, raw?.oltName),
    board: stripHtmlAndDecode(raw?.board),
    port: stripHtmlAndDecode(raw?.port),
  };
}

function sanitizeSignalEntry(raw, index) {
  const onuId = toNullableInt(raw?.onuId);
  const oltId = toNonNegativeInt(raw?.oltId);
  return {
    key: clean(raw?.key) || (onuId ? `onu:${onuId}` : `sig:${index}`),
    onuId,
    name: stripHtmlAndDecode(raw?.name),
    oltId,
    oltName: resolveOltName(oltId, raw?.oltName),
    board: stripHtmlAndDecode(raw?.board),
    port: stripHtmlAndDecode(raw?.port),
    detail: stripHtmlAndDecode(raw?.detail),
    sinceLabel: stripHtmlAndDecode(raw?.sinceLabel),
  };
}

/**
 * Normalizes a full SmartOLT snapshot, stripping HTML and serial numbers and deduplicating VIPs.
 */
export function normalizeSmartOltSnapshot(raw) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const rawSections =
    safeRaw.sections && typeof safeRaw.sections === 'object' ? safeRaw.sections : {};

  const olts = (Array.isArray(safeRaw.olts) ? safeRaw.olts : []).map(sanitizeOltEntry);
  const hubs = (Array.isArray(safeRaw.hubs) ? safeRaw.hubs : []).map((h) =>
    sanitizeInfraEntry(h, 'hub')
  );
  const sectoriales = (Array.isArray(safeRaw.sectoriales) ? safeRaw.sectoriales : []).map((s) =>
    sanitizeInfraEntry(s, 'sectorial')
  );

  const partialLos = (Array.isArray(rawSections.partialLos) ? rawSections.partialLos : [])
    .map((item) => normalizePonIslandItem('partial_los', item))
    .filter(Boolean);
  const fullLos = (Array.isArray(rawSections.fullLos) ? rawSections.fullLos : [])
    .map((item) => normalizePonIslandItem('los', item))
    .filter(Boolean);
  const powerFail = (Array.isArray(rawSections.powerFail) ? rawSections.powerFail : [])
    .map((item) => normalizePonIslandItem('power', item))
    .filter(Boolean);
  const offline = (Array.isArray(rawSections.offline) ? rawSections.offline : [])
    .map((item) => normalizePonIslandItem('offline', item))
    .filter(Boolean);
  const signalVariations = (
    Array.isArray(rawSections.signalVariations) ? rawSections.signalVariations : []
  ).map(sanitizeSignalEntry);
  const rawVipAffected = (
    Array.isArray(rawSections.vipAffected) ? rawSections.vipAffected : []
  ).map(sanitizeVipEntry);

  const deduped = deduplicateVipAffected({
    vipAffected: rawVipAffected,
    signalVariations,
    partialLos,
    fullLos,
    powerFail,
    offline,
    hubs,
    sectoriales,
  });

  const priorHidden = toNonNegativeInt(rawSections.hiddenVipCount);
  const hiddenVipCount = priorHidden + deduped.hiddenVipCount;

  const rawKpis = safeRaw.kpis && typeof safeRaw.kpis === 'object' ? safeRaw.kpis : {};
  const kpis = {
    totalOlts: rawKpis.totalOlts !== undefined ? toNonNegativeInt(rawKpis.totalOlts) : olts.length,
    oltsOnline:
      rawKpis.oltsOnline !== undefined
        ? toNonNegativeInt(rawKpis.oltsOnline)
        : olts.filter((o) => o.statusCode === 'online').length,
    oltsOffline:
      rawKpis.oltsOffline !== undefined
        ? toNonNegativeInt(rawKpis.oltsOffline)
        : olts.filter((o) => o.statusCode === 'offline').length,
    hubsOnline:
      rawKpis.hubsOnline !== undefined
        ? toNonNegativeInt(rawKpis.hubsOnline)
        : hubs.filter((h) => h.statusCode === 'online').length,
    hubsOffline:
      rawKpis.hubsOffline !== undefined
        ? toNonNegativeInt(rawKpis.hubsOffline)
        : hubs.filter((h) => h.statusCode !== 'online' && h.statusCode !== 'unknown').length,
    sectorialesOnline:
      rawKpis.sectorialesOnline !== undefined
        ? toNonNegativeInt(rawKpis.sectorialesOnline)
        : sectoriales.filter((s) => s.statusCode === 'online').length,
    sectorialesOffline:
      rawKpis.sectorialesOffline !== undefined
        ? toNonNegativeInt(rawKpis.sectorialesOffline)
        : sectoriales.filter((s) => s.statusCode !== 'online' && s.statusCode !== 'unknown').length,
    totalAlerts:
      deduped.vipAffected.length +
      signalVariations.length +
      partialLos.length +
      fullLos.length +
      powerFail.length +
      offline.length,
  };

  return {
    kpis,
    olts,
    hubs,
    sectoriales,
    sections: {
      vipAffected: deduped.vipAffected,
      hiddenVipCount,
      signalVariations,
      partialLos,
      fullLos,
      powerFail,
      offline,
    },
  };
}

const VALID_AGENT_HEALTH_STATUSES = new Set(['ok', 'circuit_open', 'error']);
const FORBIDDEN_HTML_TAG_REGEX =
  /<\s*(?:style|script|table|tr|td|div|iframe|img|svg|object|embed|form)\b/i;
const FORBIDDEN_HANDLER_REGEX = /on\w+\s*=/i;

function findForbiddenIngestContent(value, path = 'body') {
  if (typeof value === 'string') {
    if (FORBIDDEN_HTML_TAG_REGEX.test(value) || FORBIDDEN_HANDLER_REGEX.test(value)) {
      return `Raw HTML or inline event handler is not allowed at ${path}`;
    }
    return '';
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const err = findForbiddenIngestContent(value[i], `${path}[${i}]`);
      if (err) return err;
    }
    return '';
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (key.toLowerCase() === 'html') {
        return `Forbidden 'html' key at ${path}.${key}`;
      }
      const err = findForbiddenIngestContent(nested, `${path}.${key}`);
      if (err) return err;
    }
  }
  return '';
}

/**
 * Validates SmartOLT agent ingest payloads, ensuring valid agentHealth.status and no raw HTML/XSS.
 */
export function validateSmartOltIngestPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, valid: false, error: 'Payload must be a JSON object' };
  }
  const healthStatus = clean(body.agentHealth?.status);
  if (!VALID_AGENT_HEALTH_STATUSES.has(healthStatus)) {
    return {
      ok: false,
      valid: false,
      error: "agentHealth.status must be one of 'ok', 'circuit_open', or 'error'",
    };
  }
  const htmlError = findForbiddenIngestContent(body);
  if (htmlError) {
    return { ok: false, valid: false, error: htmlError };
  }
  return { ok: true, valid: true, error: '' };
}

function collectDeviceItems(snapshot) {
  const items = [];
  const olts = Array.isArray(snapshot?.olts) ? snapshot.olts : [];
  const hubs = Array.isArray(snapshot?.hubs) ? snapshot.hubs : [];
  const sectoriales = Array.isArray(snapshot?.sectoriales) ? snapshot.sectoriales : [];

  for (const olt of olts) {
    const id = toNonNegativeInt(olt?.id);
    const key = clean(olt?.key) || (id ? `olt:${id}` : '');
    if (!key) continue;
    items.push({
      key,
      kind: 'olt',
      name: stripHtmlAndDecode(olt?.name),
      statusCode: clean(olt?.statusCode) || 'unknown',
      statusLabel: stripHtmlAndDecode(olt?.statusLabel) || 'Desconocido',
    });
  }

  for (const hub of hubs) {
    const rawKey = clean(hub?.key);
    if (!rawKey) continue;
    items.push({
      key: rawKey.startsWith('hub:') ? rawKey : `hub:${rawKey}`,
      kind: 'hub',
      name: stripHtmlAndDecode(hub?.displayName || hub?.sourceName),
      statusCode: clean(hub?.statusCode) || 'unknown',
      statusLabel: stripHtmlAndDecode(hub?.statusLabel) || 'No encontrado',
    });
  }

  for (const sec of sectoriales) {
    const rawKey = clean(sec?.key);
    if (!rawKey) continue;
    items.push({
      key: rawKey.startsWith('sectorial:') ? rawKey : `sectorial:${rawKey}`,
      kind: 'sectorial',
      name: stripHtmlAndDecode(sec?.displayName || sec?.sourceName),
      statusCode: clean(sec?.statusCode) || 'unknown',
      statusLabel: stripHtmlAndDecode(sec?.statusLabel) || 'No encontrado',
    });
  }

  return items;
}

const SECTION_DESCRIPTORS = Object.freeze([
  { prop: 'partialLos', prefix: 'partial_los', kind: 'partial_los', defaultLabel: 'LOS Parcial' },
  { prop: 'fullLos', prefix: 'los', kind: 'los', defaultLabel: 'LOS Total' },
  { prop: 'powerFail', prefix: 'power', kind: 'power', defaultLabel: 'Fallo de energía' },
  { prop: 'offline', prefix: 'offline', kind: 'offline', defaultLabel: 'Offline' },
  {
    prop: 'signalVariations',
    prefix: 'degradation',
    kind: 'degradation',
    defaultLabel: 'Degradación de señal',
  },
  { prop: 'vipAffected', prefix: 'vip', kind: 'vip', defaultLabel: 'VIP Afectado' },
]);

const SECTION_KIND_SET = new Set(SECTION_DESCRIPTORS.map((d) => d.kind));

export const SMARTOLT_NOTIFIABLE_DEVICE_KINDS = Object.freeze(['olt', 'hub', 'sectorial']);
const NOTIFIABLE_DEVICE_KIND_SET = new Set(SMARTOLT_NOTIFIABLE_DEVICE_KINDS);
const NOTIFIABLE_LOS_KIND_SET = new Set(['los', 'partial_los']);

function collectActiveSectionItems(snapshot) {
  const sections = snapshot?.sections && typeof snapshot.sections === 'object' ? snapshot.sections : {};
  const items = [];

  for (const desc of SECTION_DESCRIPTORS) {
    const list = Array.isArray(sections[desc.prop]) ? sections[desc.prop] : [];
    for (const entry of list) {
      const baseKey = clean(entry?.key);
      if (!baseKey) continue;
      const portLabel =
        clean(entry?.board) !== '' && clean(entry?.port) !== ''
          ? `PON ${clean(entry.board)}/${clean(entry.port)}`
          : '';
      const itemName =
        stripHtmlAndDecode(entry?.name) ||
        [stripHtmlAndDecode(entry?.oltName), portLabel, stripHtmlAndDecode(entry?.zoneName)]
          .filter(Boolean)
          .join(' · ') ||
        baseKey;
      items.push({
        key: `${desc.prefix}:${baseKey}`,
        kind: desc.kind,
        name: itemName,
        statusCode: clean(entry?.statusCode) || 'active',
        statusLabel: stripHtmlAndDecode(entry?.statusLabel) || desc.defaultLabel,
      });
    }
  }
  return items;
}

/**
 * Builds a SmartOLT state map tracking OLTs, HUBs, Sectoriales, and active section alerts.
 */
export function buildSmartOltStateMap(snapshot, prevMap = {}) {
  const safePrev = prevMap && typeof prevMap === 'object' ? prevMap : {};
  const nextMap = {};

  for (const item of collectDeviceItems(snapshot)) {
    const prev = safePrev[item.key];
    if (item.statusCode === 'unknown' && prev && prev.statusCode && prev.statusCode !== 'unknown') {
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

  for (const item of collectActiveSectionItems(snapshot)) {
    nextMap[item.key] = {
      kind: item.kind,
      name: item.name,
      statusCode: item.statusCode,
      statusLabel: item.statusLabel,
    };
  }

  return nextMap;
}

/**
 * Detects status transitions across OLTs, HUBs, Sectoriales, and active outage/degradation/VIP sections.
 */
export function detectSmartOltStateChanges(prevMap, snapshot) {
  if (!prevMap || typeof prevMap !== 'object') {
    return [];
  }

  const changes = [];

  for (const item of collectDeviceItems(snapshot)) {
    const prev = prevMap[item.key];
    if (!prev) continue;
    const prevCode = clean(prev.statusCode);
    const prevLabel = clean(prev.statusLabel);
    if (!prevCode || prevCode === 'unknown' || item.statusCode === 'unknown') {
      continue;
    }
    if (prevCode !== item.statusCode || prevLabel.toLowerCase() !== item.statusLabel.toLowerCase()) {
      changes.push({
        itemKey: item.key,
        kind: item.kind,
        name: item.name,
        prevStatusCode: prevCode,
        prevStatusLabel: prevLabel,
        nextStatusCode: item.statusCode,
        nextStatusLabel: item.statusLabel,
      });
    }
  }

  const currentSectionItems = collectActiveSectionItems(snapshot);
  const currentSectionMap = new Map(currentSectionItems.map((item) => [item.key, item]));

  for (const item of currentSectionItems) {
    const prev = prevMap[item.key];
    if (!prev) {
      changes.push({
        itemKey: item.key,
        kind: item.kind,
        name: item.name,
        prevStatusCode: 'clear',
        prevStatusLabel: 'Normal',
        nextStatusCode: item.statusCode,
        nextStatusLabel: item.statusLabel,
      });
    } else if (clean(prev.statusCode) !== item.statusCode) {
      changes.push({
        itemKey: item.key,
        kind: item.kind,
        name: item.name,
        prevStatusCode: clean(prev.statusCode),
        prevStatusLabel: clean(prev.statusLabel),
        nextStatusCode: item.statusCode,
        nextStatusLabel: item.statusLabel,
      });
    }
  }

  for (const [key, prev] of Object.entries(prevMap)) {
    if (!prev || !SECTION_KIND_SET.has(prev.kind)) continue;
    if (!currentSectionMap.has(key)) {
      changes.push({
        itemKey: key,
        kind: prev.kind,
        name: clean(prev.name),
        prevStatusCode: clean(prev.statusCode),
        prevStatusLabel: clean(prev.statusLabel),
        nextStatusCode: 'clear',
        nextStatusLabel: 'Resuelto',
      });
    }
  }

  return changes;
}

/**
 * Filters detected SmartOLT changes to OLT/HUB/Sectorial state transitions and new/active LOS Total/Parcial alerts.
 */
export function filterNotifiableSmartOltChanges(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return [];
  }
  return changes.filter((change) => {
    const kind = clean(change?.kind).toLowerCase();
    if (NOTIFIABLE_DEVICE_KIND_SET.has(kind)) {
      return true;
    }
    if (NOTIFIABLE_LOS_KIND_SET.has(kind)) {
      return clean(change?.nextStatusCode).toLowerCase() !== 'clear';
    }
    return false;
  });
}

function hashSmartOltFingerprintHex(input) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Builds an order-independent deterministic fingerprint for a SmartOLT change batch (Web Push tag deduplication).
 */
export function buildSmartOltChangeFingerprint(changes = []) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return 'empty';
  }
  const canonical = changes
    .slice()
    .sort((a, b) => {
      const keyA = clean(a?.itemKey);
      const keyB = clean(b?.itemKey);
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
    })
    .map((change) => {
      const itemKey = clean(change?.itemKey);
      const prev = clean(change?.prevStatusCode || change?.prevStatusLabel);
      const next = clean(change?.nextStatusCode || change?.nextStatusLabel);
      return `${itemKey}:${prev}->${next}`;
    })
    .join('|');

  return hashSmartOltFingerprintHex(canonical);
}

/**
 * Computes snapshot freshness relative to nowMs and staleAfterMs (default 180s).
 */
export function computeSnapshotFreshness(
  receivedAtIso,
  nowMs = Date.now(),
  staleAfterMs = 180_000
) {
  const raw = clean(receivedAtIso);
  if (!raw) {
    return { stale: true, ageSeconds: null };
  }
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) {
    return { stale: true, ageSeconds: null };
  }
  const ageMs = Math.max(0, nowMs - ts);
  return {
    stale: ageMs >= staleAfterMs,
    ageSeconds: Math.floor(ageMs / 1000),
  };
}
