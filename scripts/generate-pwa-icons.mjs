import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeRgbaPng(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idats = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: depth=${bitDepth}, colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  const pixels = Buffer.alloc(width * height * 4);
  const unpacked = Buffer.alloc(width * height * bpp);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? unpacked[dstRow + x - bpp] : 0;
      const b = y > 0 ? unpacked[dstRow - stride + x] : 0;
      const c = x >= bpp && y > 0 ? unpacked[dstRow - stride + x - bpp] : 0;
      let val = raw[srcRow + x];
      if (filter === 1) val = (val + a) & 0xff;
      else if (filter === 2) val = (val + b) & 0xff;
      else if (filter === 3) val = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (val + paethPredictor(a, b, c)) & 0xff;
      unpacked[dstRow + x] = val;
    }
  }

  if (bpp === 4) {
    unpacked.copy(pixels);
  } else {
    for (let i = 0, j = 0; i < unpacked.length; i += 3, j += 4) {
      pixels[j] = unpacked[i];
      pixels[j + 1] = unpacked[i + 1];
      pixels[j + 2] = unpacked[i + 2];
      pixels[j + 3] = 255;
    }
  }

  return { width, height, pixels };
}

function detectEmblemBounds(src) {
  const maxScanY = Math.min(src.height, 310);
  let minX = src.width;
  let maxX = -1;
  let minY = src.height;
  let maxY = -1;

  for (let y = 0; y < maxScanY; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      const i = (y * src.width + x) * 4;
      const lum = src.pixels[i] + src.pixels[i + 1] + src.pixels[i + 2];
      if (lum > 30) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { cx: src.width / 2, cy: src.height / 2, bw: src.width, bh: src.height };
  }

  return {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    bw: maxX - minX + 1,
    bh: maxY - minY + 1,
  };
}

function sampleBilinear(src, sx, sy) {
  const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
  const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
  const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
  const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
  const fx = Math.max(0, Math.min(1, sx - x0));
  const fy = Math.max(0, Math.min(1, sy - y0));

  const i00 = (y0 * src.width + x0) * 4;
  const i10 = (y0 * src.width + x1) * 4;
  const i01 = (y1 * src.width + x0) * 4;
  const i11 = (y1 * src.width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    src.pixels[i00] * w00 + src.pixels[i10] * w10 + src.pixels[i01] * w01 + src.pixels[i11] * w11,
    src.pixels[i00 + 1] * w00 + src.pixels[i10 + 1] * w10 + src.pixels[i01 + 1] * w01 + src.pixels[i11 + 1] * w11,
    src.pixels[i00 + 2] * w00 + src.pixels[i10 + 2] * w10 + src.pixels[i01 + 2] * w01 + src.pixels[i11 + 2] * w11,
    src.pixels[i00 + 3] * w00 + src.pixels[i10 + 3] * w10 + src.pixels[i01 + 3] * w01 + src.pixels[i11 + 3] * w11,
  ];
}

function renderResampledSquare(src, cropCenterX, cropCenterY, cropSize, targetSize, { monochromeBadge = false, maxSourceY = src.height } = {}) {
  const out = Buffer.alloc(targetSize * targetSize * 4);
  const halfCrop = cropSize / 2;
  const cropLeft = cropCenterX - halfCrop;
  const cropTop = cropCenterY - halfCrop;
  const scale = cropSize / targetSize;
  const supersample = scale > 1.2 ? 3 : 2;

  for (let y = 0; y < targetSize; y += 1) {
    for (let x = 0; x < targetSize; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      const samples = supersample * supersample;

      for (let sy = 0; sy < supersample; sy += 1) {
        const py = cropTop + (y + (sy + 0.5) / supersample) * scale;
        for (let sx = 0; sx < supersample; sx += 1) {
          const px = cropLeft + (x + (sx + 0.5) / supersample) * scale;
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 255;
          if (px >= 0 && px < src.width && py >= 0 && py < maxSourceY) {
            [r, g, b, a] = sampleBilinear(src, px, py);
          }
          rSum += r;
          gSum += g;
          bSum += b;
          aSum += a;
        }
      }

      const r = rSum / samples;
      const g = gSum / samples;
      const b = bSum / samples;
      const a = aSum / samples;
      const idx = (y * targetSize + x) * 4;

      if (monochromeBadge) {
        const lum = Math.max(r, g, b);
        const alpha = Math.max(0, Math.min(1, (lum - 18) / 110)) * 255;
        out[idx] = 255;
        out[idx + 1] = 255;
        out[idx + 2] = 255;
        out[idx + 3] = Math.round(alpha);
      } else {
        out[idx] = Math.round(r);
        out[idx + 1] = Math.round(g);
        out[idx + 2] = Math.round(b);
        out[idx + 3] = Math.round(a);
      }
    }
  }

  return encodeRgbaPng(targetSize, targetSize, out);
}

const outDir = path.resolve(process.cwd(), 'icons');
const sourcePath = path.join(outDir, 'wave-source.png');
const src = decodeRgbaPng(fs.readFileSync(sourcePath));
const bounds = detectEmblemBounds(src);
const emblemCropSize = Math.round(Math.max(bounds.bw, bounds.bh) * 1.32);
const badgeCropSize = Math.round(Math.max(bounds.bw, bounds.bh) * 1.18);
const emblemMaxSourceY = 304;

const outputs = [
  {
    name: 'favicon-32.png',
    data: renderResampledSquare(src, bounds.cx, bounds.cy, emblemCropSize, 32, {
      maxSourceY: emblemMaxSourceY,
    }),
  },
  {
    name: 'apple-touch-icon.png',
    data: renderResampledSquare(src, bounds.cx, bounds.cy, emblemCropSize, 180, {
      maxSourceY: emblemMaxSourceY,
    }),
  },
  {
    name: 'icon-192.png',
    data: renderResampledSquare(src, bounds.cx, bounds.cy, emblemCropSize, 192, {
      maxSourceY: emblemMaxSourceY,
    }),
  },
  {
    name: 'icon-512.png',
    data: renderResampledSquare(src, bounds.cx, bounds.cy, emblemCropSize, 512, {
      maxSourceY: emblemMaxSourceY,
    }),
  },
  {
    name: 'badge-96.png',
    data: renderResampledSquare(src, bounds.cx, bounds.cy, badgeCropSize, 96, {
      monochromeBadge: true,
      maxSourceY: emblemMaxSourceY,
    }),
  },
];

for (const item of outputs) {
  const target = path.join(outDir, item.name);
  fs.writeFileSync(target, item.data);
  console.log(`Generated ${path.relative(process.cwd(), target)} (${item.data.length} bytes)`);
}
