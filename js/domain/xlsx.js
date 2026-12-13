const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Computes the IEEE 802.3 CRC-32 checksum for a byte array.
 */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, safeDate.getUTCFullYear());
  const month = safeDate.getUTCMonth() + 1;
  const day = safeDate.getUTCDate();
  const hours = safeDate.getUTCHours();
  const minutes = safeDate.getUTCMinutes();
  const seconds = Math.floor(safeDate.getUTCSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Packages entries into an uncompressed (STORE) ZIP archive with UTF-8 filenames.
 */
export function buildZip(entries = [], { date = new Date() } = {}) {
  const { dosTime, dosDate } = toDosDateTime(date);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(String(entry?.name ?? ''));
    const rawData = entry?.data ?? '';
    const dataBytes = rawData instanceof Uint8Array ? rawData : textEncoder.encode(String(rawData));
    const checksum = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true); // Local file header signature
    ldv.setUint16(4, 20, true); // Version needed to extract (2.0)
    ldv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    ldv.setUint16(8, 0, true); // Compression method 0 (STORE)
    ldv.setUint16(10, dosTime, true);
    ldv.setUint16(12, dosDate, true);
    ldv.setUint32(14, checksum, true);
    ldv.setUint32(18, size, true);
    ldv.setUint32(22, size, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true); // Central file header signature
    cdv.setUint16(4, 20, true); // Version made by
    cdv.setUint16(6, 20, true); // Version needed to extract
    cdv.setUint16(8, 0x0800, true); // UTF-8 filename flag
    cdv.setUint16(10, 0, true); // Compression method 0 (STORE)
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, checksum, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true); // Extra field length
    cdv.setUint16(32, 0, true); // File comment length
    cdv.setUint16(34, 0, true); // Disk number start
    cdv.setUint16(36, 0, true); // Internal file attributes
    cdv.setUint32(38, 0, true); // External file attributes
    cdv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.length;
  }

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true); // End of central dir signature
  edv.setUint16(4, 0, true); // Number of this disk
  edv.setUint16(6, 0, true); // Disk where central directory starts
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralDirSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true); // Comment length

  const totalSize = offset + centralDirSize + eocd.length;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    result.set(part, cursor);
    cursor += part.length;
  }
  result.set(eocd, cursor);
  return result;
}

/**
 * Sanitizes text for XML 1.0: normalizes line breaks and strips illegal control characters.
 */
export function sanitizeXmlText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

/**
 * Escapes XML special characters after sanitizing illegal control characters.
 */
export function escapeXml(value) {
  return sanitizeXmlText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Converts a 1-based column index into an Excel column letter (e.g. 1 -> A, 20 -> T, 27 -> AA).
 */
export function colIndexToLetter(index) {
  let num = Math.floor(Number(index));
  if (!Number.isFinite(num) || num < 1) {
    throw new RangeError(`Invalid 1-based column index: ${index}`);
  }
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

/**
 * Formats an A1 cell reference from 1-based row and column indices.
 */
export function cellRef(rowIdx, colIdx) {
  return `${colIndexToLetter(colIdx)}${rowIdx}`;
}

/**
 * Sanitizes a worksheet name according to Excel's 31-character and forbidden character rules.
 */
export function sanitizeSheetName(name) {
  const cleaned = sanitizeXmlText(name)
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Hoja';
  return cleaned.slice(0, 31).trim() || 'Hoja';
}

/**
 * Computes an appropriate Excel column width from header and cell values.
 */
export function computeColumnWidth(values = [], { min = 10, max = 46, padding = 3 } = {}) {
  let maxLen = 0;
  for (const val of values) {
    const text = sanitizeXmlText(val);
    if (!text) continue;
    const lines = text.split('\n');
    for (const line of lines) {
      if (line.length > maxLen) {
        maxLen = line.length;
      }
    }
  }
  return Math.max(min, Math.min(max, maxLen + padding));
}

/**
 * Estimates wrapped row height in points based on cell text lengths and column widths.
 */
export function estimateWrappedRowHeight(
  textsWithWidths = [],
  { baseHeight = 20, lineHeight = 14.5, padding = 6, maxHeight = 160 } = {}
) {
  let maxLines = 1;
  for (const item of textsWithWidths) {
    const text = sanitizeXmlText(item?.text);
    if (!text) continue;
    const width = Math.max(4, Number(item?.width) || 12);
    const effectiveChars = Math.max(4, Math.floor(width - 2));
    const paragraphs = text.split('\n');
    let totalLines = 0;
    for (const para of paragraphs) {
      totalLines += Math.max(1, Math.ceil(para.length / effectiveChars));
    }
    if (totalLines > maxLines) {
      maxLines = totalLines;
    }
  }
  if (maxLines <= 1) return baseHeight;
  return Math.min(maxHeight, Math.max(baseHeight, Math.round((maxLines * lineHeight + padding) * 10) / 10));
}

function normalizeArgb(color) {
  if (!color) return '';
  const clean = String(color).trim().replace(/^#/, '').toUpperCase();
  if (clean.length === 6) return `FF${clean}`;
  if (clean.length === 8) return clean;
  return '';
}

function serializeFont(font) {
  const parts = ['<font>'];
  if (font.bold) parts.push('<b/>');
  if (font.italic) parts.push('<i/>');
  parts.push(`<sz val="${font.size}"/>`);
  if (font.color) parts.push(`<color rgb="${font.color}"/>`);
  parts.push(`<name val="${escapeXml(font.name)}"/>`);
  parts.push(`<family val="${font.family}"/>`);
  parts.push('</font>');
  return parts.join('');
}

function serializeFill(fill) {
  if (fill.patternType === 'none' || fill.patternType === 'gray125') {
    return `<fill><patternFill patternType="${fill.patternType}"/></fill>`;
  }
  return `<fill><patternFill patternType="${fill.patternType}"><fgColor rgb="${fill.fgColor}"/><bgColor indexed="64"/></patternFill></fill>`;
}

function serializeBorderSide(tag, side) {
  if (!side || !side.style) {
    return `<${tag}/>`;
  }
  if (side.color) {
    return `<${tag} style="${side.style}"><color rgb="${side.color}"/></${tag}>`;
  }
  return `<${tag} style="${side.style}"/>`;
}

function serializeBorder(border) {
  return [
    '<border>',
    serializeBorderSide('left', border.left),
    serializeBorderSide('right', border.right),
    serializeBorderSide('top', border.top),
    serializeBorderSide('bottom', border.bottom),
    '<diagonal/>',
    '</border>',
  ].join('');
}

/**
 * Manages deduplicated ECMA-376 fonts, fills, borders, number formats, and cellXfs styles.
 */
export function createStyleRegistry() {
  const fonts = [
    { name: 'Calibri', size: 10, color: 'FF112236', bold: false, italic: false, family: 2 },
  ];
  const fontIndex = new Map([[JSON.stringify(fonts[0]), 0]]);

  const fills = [
    { patternType: 'none', fgColor: '' },
    { patternType: 'gray125', fgColor: '' },
  ];
  const fillIndex = new Map([
    [JSON.stringify(fills[0]), 0],
    [JSON.stringify(fills[1]), 1],
  ]);

  const borders = [
    { left: null, right: null, top: null, bottom: null },
  ];
  const borderIndex = new Map([[JSON.stringify(borders[0]), 0]]);

  const customNumFmts = new Map();

  const xfs = [
    {
      numFmtId: 0,
      fontId: 0,
      fillId: 0,
      borderId: 0,
      alignment: null,
    },
  ];
  const xfIndex = new Map([[JSON.stringify(xfs[0]), 0]]);

  function internFont(fontSpec) {
    const normalized = {
      name: String(fontSpec?.name || 'Calibri'),
      size: Number(fontSpec?.size) || 10,
      color: normalizeArgb(fontSpec?.color) || 'FF112236',
      bold: Boolean(fontSpec?.bold),
      italic: Boolean(fontSpec?.italic),
      family: Number(fontSpec?.family) || 2,
    };
    const key = JSON.stringify(normalized);
    if (fontIndex.has(key)) return fontIndex.get(key);
    const idx = fonts.length;
    fonts.push(normalized);
    fontIndex.set(key, idx);
    return idx;
  }

  function internFill(fillSpec) {
    const fgColor = normalizeArgb(fillSpec?.fgColor || fillSpec?.color);
    if (!fgColor) return 0;
    const normalized = {
      patternType: fillSpec?.patternType || 'solid',
      fgColor,
    };
    const key = JSON.stringify(normalized);
    if (fillIndex.has(key)) return fillIndex.get(key);
    const idx = fills.length;
    fills.push(normalized);
    fillIndex.set(key, idx);
    return idx;
  }

  function normalizeSide(side) {
    if (!side || !side.style) return null;
    return {
      style: String(side.style),
      color: normalizeArgb(side.color) || 'FFD7E1EC',
    };
  }

  function internBorder(borderSpec) {
    if (!borderSpec) return 0;
    const normalized = {
      left: normalizeSide(borderSpec.left),
      right: normalizeSide(borderSpec.right),
      top: normalizeSide(borderSpec.top),
      bottom: normalizeSide(borderSpec.bottom),
    };
    const key = JSON.stringify(normalized);
    if (borderIndex.has(key)) return borderIndex.get(key);
    const idx = borders.length;
    borders.push(normalized);
    borderIndex.set(key, idx);
    return idx;
  }

  function registerStyle({ font, fill, border, alignment, numFmtId = 0 } = {}) {
    const fontId = font ? internFont(font) : 0;
    const fillId = fill ? internFill(fill) : 0;
    const borderId = border ? internBorder(border) : 0;
    const resolvedNumFmtId = Number(numFmtId) || 0;
    if (resolvedNumFmtId === 164 && !customNumFmts.has(164)) {
      customNumFmts.set(164, '0.0%');
    }

    const normAlign = alignment
      ? {
          horizontal: alignment.horizontal || '',
          vertical: alignment.vertical || '',
          wrapText: Boolean(alignment.wrapText),
        }
      : null;

    const xf = {
      numFmtId: resolvedNumFmtId,
      fontId,
      fillId,
      borderId,
      alignment: normAlign && (normAlign.horizontal || normAlign.vertical || normAlign.wrapText) ? normAlign : null,
    };

    const key = JSON.stringify(xf);
    if (xfIndex.has(key)) return xfIndex.get(key);
    const idx = xfs.length;
    xfs.push(xf);
    xfIndex.set(key, idx);
    return idx;
  }

  function toXml() {
    const parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    ];

    if (customNumFmts.size > 0) {
      parts.push(`<numFmts count="${customNumFmts.size}">`);
      for (const [id, code] of customNumFmts.entries()) {
        parts.push(`<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`);
      }
      parts.push('</numFmts>');
    }

    parts.push(`<fonts count="${fonts.length}">`);
    for (const font of fonts) {
      parts.push(serializeFont(font));
    }
    parts.push('</fonts>');

    parts.push(`<fills count="${fills.length}">`);
    for (const fill of fills) {
      parts.push(serializeFill(fill));
    }
    parts.push('</fills>');

    parts.push(`<borders count="${borders.length}">`);
    for (const border of borders) {
      parts.push(serializeBorder(border));
    }
    parts.push('</borders>');

    parts.push('<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>');

    parts.push(`<cellXfs count="${xfs.length}">`);
    for (const xf of xfs) {
      const attrs = [
        `numFmtId="${xf.numFmtId}"`,
        `fontId="${xf.fontId}"`,
        `fillId="${xf.fillId}"`,
        `borderId="${xf.borderId}"`,
        'xfId="0"',
      ];
      if (xf.numFmtId !== 0) attrs.push('applyNumberFormat="1"');
      if (xf.fontId !== 0) attrs.push('applyFont="1"');
      if (xf.fillId !== 0) attrs.push('applyFill="1"');
      if (xf.borderId !== 0) attrs.push('applyBorder="1"');
      if (xf.alignment) {
        attrs.push('applyAlignment="1"');
        const alignAttrs = [];
        if (xf.alignment.horizontal) alignAttrs.push(`horizontal="${xf.alignment.horizontal}"`);
        if (xf.alignment.vertical) alignAttrs.push(`vertical="${xf.alignment.vertical}"`);
        if (xf.alignment.wrapText) alignAttrs.push('wrapText="1"');
        parts.push(`<xf ${attrs.join(' ')}><alignment ${alignAttrs.join(' ')}/></xf>`);
      } else {
        parts.push(`<xf ${attrs.join(' ')}/>`);
      }
    }
    parts.push('</cellXfs>');

    parts.push('<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>');
    parts.push('</styleSheet>');
    return parts.join('');
  }

  return {
    registerStyle,
    toXml,
  };
}

/**
 * Creates an OOXML workbook builder capable of producing multi-sheet styled .xlsx files.
 */
export function createWorkbook({
  title = 'Reporte NOC Wave',
  subject = 'Exportación de datos',
  creator = 'NOC Wave',
  createdAt = new Date(),
} = {}) {
  const styles = createStyleRegistry();
  const sharedStrings = [];
  const sharedStringMap = new Map();
  const sheets = [];
  const usedSheetNames = new Set();

  function internSharedString(rawText) {
    const clean = sanitizeXmlText(rawText);
    if (sharedStringMap.has(clean)) {
      return sharedStringMap.get(clean);
    }
    const idx = sharedStrings.length;
    sharedStrings.push(clean);
    sharedStringMap.set(clean, idx);
    return idx;
  }

  function makeUniqueSheetName(requestedName) {
    const base = sanitizeSheetName(requestedName);
    if (!usedSheetNames.has(base.toLowerCase())) {
      usedSheetNames.add(base.toLowerCase());
      return base;
    }
    for (let n = 2; n < 100; n++) {
      const suffix = ` (${n})`;
      const candidate = `${base.slice(0, 31 - suffix.length).trim()}${suffix}`;
      if (!usedSheetNames.has(candidate.toLowerCase())) {
        usedSheetNames.add(candidate.toLowerCase());
        return candidate;
      }
    }
    return base;
  }

  function addSheet(
    name,
    {
      tabColor = '',
      showGridLines = true,
      freezeRows = 0,
      freezeCols = 0,
      orientation = 'landscape',
      paperSize = 1,
      fitToWidth = 1,
      fitToHeight = 0,
      printTitleRows = null,
    } = {}
  ) {
    const sheetName = makeUniqueSheetName(name);
    const sheetIndex = sheets.length;
    const rows = new Map();
    const rowHeights = new Map();
    const colWidths = [];
    const merges = [];
    let autoFilterRange = '';
    let maxRow = 1;
    let maxCol = 1;

    function ensureRow(rowIdx) {
      let rowMap = rows.get(rowIdx);
      if (!rowMap) {
        rowMap = new Map();
        rows.set(rowIdx, rowMap);
      }
      return rowMap;
    }

    function trackBounds(rowIdx, colIdx) {
      if (rowIdx > maxRow) maxRow = rowIdx;
      if (colIdx > maxCol) maxCol = colIdx;
    }

    function setColumns(widths = []) {
      colWidths.length = 0;
      for (let i = 0; i < widths.length; i++) {
        colWidths.push(Number(widths[i]) || 12);
      }
      if (widths.length > maxCol) {
        maxCol = widths.length;
      }
    }

    function setRowHeight(rowIdx, height) {
      const num = Number(height);
      if (Number.isFinite(num) && num > 0) {
        rowHeights.set(rowIdx, num);
      }
    }

    function setCell(rowIdx, colIdx, value, { style = 0, type, formula } = {}) {
      trackBounds(rowIdx, colIdx);
      const rowMap = ensureRow(rowIdx);
      const styleId = Number(style) || 0;

      if (formula) {
        const cleanFormula = sanitizeXmlText(formula).replace(/^=+/, '');
        const cachedNum =
          typeof value === 'number' && Number.isFinite(value)
            ? value
            : value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
              ? Number(value)
              : null;
        rowMap.set(colIdx, {
          kind: 'formula',
          formula: cleanFormula,
          cachedValue: cachedNum,
          style: styleId,
        });
        return;
      }

      if (
        type === 'n' ||
        (!type && typeof value === 'number' && Number.isFinite(value))
      ) {
        const num = Number(value);
        if (Number.isFinite(num)) {
          rowMap.set(colIdx, { kind: 'number', value: num, style: styleId });
          return;
        }
      }

      if (value === null || value === undefined || value === '') {
        rowMap.set(colIdx, { kind: 'empty', style: styleId });
        return;
      }

      const strIdx = internSharedString(value);
      rowMap.set(colIdx, { kind: 'shared', value: strIdx, style: styleId });
    }

    function merge(startRow, startCol, endRow, endCol, style = 0) {
      const r1 = Math.min(startRow, endRow);
      const r2 = Math.max(startRow, endRow);
      const c1 = Math.min(startCol, endCol);
      const c2 = Math.max(startCol, endCol);
      trackBounds(r2, c2);
      merges.push(`${cellRef(r1, c1)}:${cellRef(r2, c2)}`);

      const styleId = Number(style) || 0;
      for (let r = r1; r <= r2; r++) {
        const rowMap = ensureRow(r);
        for (let c = c1; c <= c2; c++) {
          const existing = rowMap.get(c);
          if (r === r1 && c === c1 && existing) {
            if (style !== undefined) {
              existing.style = styleId;
            }
          } else if (!existing) {
            rowMap.set(c, { kind: 'empty', style: styleId });
          } else if (style !== undefined) {
            existing.style = styleId;
          }
        }
      }
    }

    function setAutoFilter(startRow, startCol, endRow, endCol) {
      const r1 = Math.min(startRow, endRow);
      const r2 = Math.max(startRow, endRow);
      const c1 = Math.min(startCol, endCol);
      const c2 = Math.max(startCol, endCol);
      autoFilterRange = `${cellRef(r1, c1)}:${cellRef(r2, c2)}`;
    }

    function toXml() {
      const parts = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      ];

      // 1. sheetPr
      const normTab = normalizeArgb(tabColor);
      parts.push('<sheetPr>');
      if (normTab) {
        parts.push(`<tabColor rgb="${normTab}"/>`);
      }
      parts.push('<pageSetUpPr fitToPage="1"/>');
      parts.push('</sheetPr>');

      // 2. dimension
      parts.push(`<dimension ref="A1:${cellRef(maxRow, maxCol)}"/>`);

      // 3. sheetViews
      const viewAttrs = [];
      if (sheetIndex === 0) viewAttrs.push('tabSelected="1"');
      if (!showGridLines) viewAttrs.push('showGridLines="0"');
      viewAttrs.push('workbookViewId="0"');
      parts.push('<sheetViews>');
      if (freezeRows > 0 || freezeCols > 0) {
        const topLeft = cellRef(freezeRows + 1, freezeCols + 1);
        const activePane =
          freezeRows > 0 && freezeCols > 0
            ? 'bottomRight'
            : freezeRows > 0
              ? 'bottomLeft'
              : 'topRight';
        parts.push(`<sheetView ${viewAttrs.join(' ')}>`);
        const paneAttrs = [];
        if (freezeCols > 0) paneAttrs.push(`xSplit="${freezeCols}"`);
        if (freezeRows > 0) paneAttrs.push(`ySplit="${freezeRows}"`);
        paneAttrs.push(`topLeftCell="${topLeft}"`);
        paneAttrs.push(`activePane="${activePane}"`);
        paneAttrs.push('state="frozen"');
        parts.push(`<pane ${paneAttrs.join(' ')}/>`);
        parts.push(`<selection pane="${activePane}" activeCell="${topLeft}" sqref="${topLeft}"/>`);
        parts.push('</sheetView>');
      } else {
        parts.push(`<sheetView ${viewAttrs.join(' ')}/>`);
      }
      parts.push('</sheetViews>');

      // 4. sheetFormatPr
      parts.push('<sheetFormatPr defaultRowHeight="20"/>');

      // 5. cols
      if (colWidths.length > 0) {
        parts.push('<cols>');
        for (let i = 0; i < colWidths.length; i++) {
          const colNum = i + 1;
          parts.push(`<col min="${colNum}" max="${colNum}" width="${colWidths[i]}" customWidth="1"/>`);
        }
        parts.push('</cols>');
      }

      // 6. sheetData
      parts.push('<sheetData>');
      const sortedRowNums = Array.from(rows.keys()).sort((a, b) => a - b);
      for (const r of sortedRowNums) {
        const rowMap = rows.get(r);
        const height = rowHeights.get(r);
        const rowAttrs = [`r="${r}"`];
        if (height) {
          rowAttrs.push(`ht="${height}"`, 'customHeight="1"');
        }
        parts.push(`<row ${rowAttrs.join(' ')}>`);
        const sortedColNums = Array.from(rowMap.keys()).sort((a, b) => a - b);
        for (const c of sortedColNums) {
          const cell = rowMap.get(c);
          const ref = cellRef(r, c);
          const sAttr = cell.style ? ` s="${cell.style}"` : '';
          if (cell.kind === 'formula') {
            const valPart =
              cell.cachedValue !== null && cell.cachedValue !== undefined
                ? `<v>${cell.cachedValue}</v>`
                : '';
            parts.push(`<c r="${ref}"${sAttr}><f>${escapeXml(cell.formula)}</f>${valPart}</c>`);
          } else if (cell.kind === 'number') {
            parts.push(`<c r="${ref}"${sAttr}><v>${cell.value}</v></c>`);
          } else if (cell.kind === 'shared') {
            parts.push(`<c r="${ref}" t="s"${sAttr}><v>${cell.value}</v></c>`);
          } else {
            parts.push(`<c r="${ref}"${sAttr}/>`);
          }
        }
        parts.push('</row>');
      }
      parts.push('</sheetData>');

      // 7. autoFilter (must precede mergeCells per ECMA-376 CT_Worksheet)
      if (autoFilterRange) {
        parts.push(`<autoFilter ref="${autoFilterRange}"/>`);
      }

      // 8. mergeCells
      if (merges.length > 0) {
        parts.push(`<mergeCells count="${merges.length}">`);
        for (const m of merges) {
          parts.push(`<mergeCell ref="${m}"/>`);
        }
        parts.push('</mergeCells>');
      }

      // 9. pageMargins
      parts.push('<pageMargins left="0.45" right="0.45" top="0.55" bottom="0.55" header="0.25" footer="0.25"/>');

      // 10. pageSetup
      parts.push(
        `<pageSetup paperSize="${paperSize}" orientation="${orientation}" fitToWidth="${fitToWidth}" fitToHeight="${fitToHeight}"/>`
      );

      parts.push('</worksheet>');
      return parts.join('');
    }

    const sheetObj = {
      name: sheetName,
      sheetIndex,
      printTitleRows: Array.isArray(printTitleRows) && printTitleRows.length === 2 ? printTitleRows : null,
      setColumns,
      setRowHeight,
      setCell,
      merge,
      setAutoFilter,
      toXml,
    };
    sheets.push(sheetObj);
    return sheetObj;
  }

  function buildSharedStringsXml() {
    const parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">`,
    ];
    for (const str of sharedStrings) {
      parts.push(`<si><t xml:space="preserve">${escapeXml(str)}</t></si>`);
    }
    parts.push('</sst>');
    return parts.join('');
  }

  function buildWorkbookXml() {
    const parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="15000"/></bookViews>',
      '<sheets>',
    ];
    for (let i = 0; i < sheets.length; i++) {
      parts.push(`<sheet name="${escapeXml(sheets[i].name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`);
    }
    parts.push('</sheets>');

    const printDefs = [];
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      if (s.printTitleRows) {
        const [rStart, rEnd] = s.printTitleRows;
        const escapedName = s.name.replace(/'/g, "''");
        printDefs.push(
          `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escapeXml(escapedName)}'!$${rStart}:$${rEnd}</definedName>`
        );
      }
    }
    if (printDefs.length > 0) {
      parts.push(`<definedNames>${printDefs.join('')}</definedNames>`);
    }

    parts.push('<calcPr calcId="191029" fullCalcOnLoad="1"/>');
    parts.push('</workbook>');
    return parts.join('');
  }

  function buildWorkbookRelsXml() {
    const parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ];
    let nextId = 1;
    for (let i = 0; i < sheets.length; i++) {
      parts.push(
        `<Relationship Id="rId${nextId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      );
      nextId++;
    }
    parts.push(
      `<Relationship Id="rId${nextId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    );
    nextId++;
    parts.push(
      `<Relationship Id="rId${nextId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
    );
    parts.push('</Relationships>');
    return parts.join('');
  }

  function buildContentTypesXml() {
    const parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>',
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
    ];
    for (let i = 0; i < sheets.length; i++) {
      parts.push(
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      );
    }
    parts.push('</Types>');
    return parts.join('');
  }

  function buildRootRelsXml() {
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>',
      '</Relationships>',
    ].join('');
  }

  function buildCorePropsXml() {
    const safeDate = createdAt instanceof Date && !Number.isNaN(createdAt.getTime()) ? createdAt : new Date();
    const iso = safeDate.toISOString();
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
      `<dc:title>${escapeXml(title)}</dc:title>`,
      `<dc:subject>${escapeXml(subject)}</dc:subject>`,
      `<dc:creator>${escapeXml(creator)}</dc:creator>`,
      `<cp:lastModifiedBy>${escapeXml(creator)}</cp:lastModifiedBy>`,
      `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>`,
      `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>`,
      '</cp:coreProperties>',
    ].join('');
  }

  function buildAppPropsXml() {
    const titles = sheets.map((s) => `<vt:lpstr>${escapeXml(s.name)}</vt:lpstr>`).join('');
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">',
      '<Application>NOC Wave</Application>',
      '<DocSecurity>0</DocSecurity>',
      '<ScaleCrop>false</ScaleCrop>',
      '<HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Hojas de cálculo</vt:lpstr></vt:variant><vt:variant><vt:i4>',
      String(sheets.length),
      '</vt:i4></vt:variant></vt:vector></HeadingPairs>',
      `<TitlesOfParts><vt:vector size="${sheets.length}" baseType="lpstr">${titles}</vt:vector></TitlesOfParts>`,
      `<Company>${escapeXml(creator)}</Company>`,
      '</Properties>',
    ].join('');
  }

  function toUint8Array() {
    if (sheets.length === 0) {
      addSheet('Datos');
    }
    const entries = [
      { name: '[Content_Types].xml', data: buildContentTypesXml() },
      { name: '_rels/.rels', data: buildRootRelsXml() },
      { name: 'docProps/core.xml', data: buildCorePropsXml() },
      { name: 'docProps/app.xml', data: buildAppPropsXml() },
      { name: 'xl/workbook.xml', data: buildWorkbookXml() },
      { name: 'xl/_rels/workbook.xml.rels', data: buildWorkbookRelsXml() },
      { name: 'xl/styles.xml', data: styles.toXml() },
      { name: 'xl/sharedStrings.xml', data: buildSharedStringsXml() },
    ];
    for (let i = 0; i < sheets.length; i++) {
      entries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: sheets[i].toXml(),
      });
    }
    return buildZip(entries, { date: createdAt });
  }

  return {
    styles,
    addSheet,
    toUint8Array,
  };
}
