/**
 * IPP Print Test — URF (AirPrint) format
 * The Epson L6270 advertises: document-format-preferred=image/urf
 * URF is Apple's AirPrint raster format; Epson printers support it natively.
 *
 * Usage:
 *   node test-print.js              — half-black test pattern
 *   node test-print.js image.jpg    — print JPEG  (needs: npm install jpeg-js)
 */

const https = require('https');
const fs    = require('fs');

const PRINTER_IP  = '192.168.0.103';
const ENDPOINT    = `https://${PRINTER_IP}:631/ipp/print`;
const PRINTER_URI = `ipps://${PRINTER_IP}:631/ipp/print`;
const DPI         = 300;
const A4_W        = Math.round(210 / 25.4 * DPI);  // 2480
const A4_H        = Math.round(297 / 25.4 * DPI);  // 3508

// ── URF (UNIRAST) builder ─────────────────────────────────────────────────────
// Format: "UNIRAST\0" + 4-byte page count + per-page (32-byte header + PackBits rows)
// Printer advertises: URF:CP1,PQ4-5,RS300,SRGB24,W8,V1.4
// Using W8 = 8-bit grayscale, 1 byte per pixel

function packBitsEncodeRow(grayRow) {
  // Apple PackBits: signed byte n
  //   n in [0,127]   → n+1 literal pixels follow
  //   n in [-127,-1] → repeat next pixel (-n+1) times
  //   n = -128       → no-op
  // As unsigned: [0,127]=literal, [129,255]=repeat(257-b times), [128]=noop
  const result = [];
  const len = grayRow.length;
  let i = 0;
  while (i < len) {
    // Count identical pixels (repeat run)
    let r = 1;
    while (r < 128 && i + r < len && grayRow[i + r] === grayRow[i]) r++;
    if (r >= 2) {
      result.push(257 - r);        // unsigned: 129=128 repeats, 255=2 repeats
      result.push(grayRow[i]);
      i += r;
      continue;
    }
    // Count literal run (until a repeat of 2+ starts)
    let l = 1;
    while (l < 128 && i + l < len) {
      if (i + l + 1 < len && grayRow[i + l] === grayRow[i + l + 1]) break;
      l++;
    }
    result.push(l - 1);            // unsigned: 0=1 literal, 127=128 literals
    for (let p = 0; p < l; p++) result.push(grayRow[i + p]);
    i += l;
  }
  return Buffer.from(result);
}

function buildUrfDocument(grayPixels, width, height) {
  // File header
  const magic     = Buffer.from('UNIRAST\0', 'ascii');  // 8 bytes
  const pageCount = Buffer.alloc(4); pageCount.writeUInt32BE(1, 0);

  // Per-page header (32 bytes)
  const ph = Buffer.alloc(32, 0);
  ph[0] = 8;   // BitsPerPixel = 8  (W8 = 8-bit grayscale)
  ph[1] = 1;   // ColorSpace   = 1  (0=sRGB, 1=sGray)
  ph[2] = 0;   // DuplexMode   = 0  (simplex)
  ph[3] = 4;   // Quality      = 4  (normal)
  // bytes 4-7: reserved (0)
  ph.writeUInt32BE(width,  8);   // Width
  ph.writeUInt32BE(height, 12);  // Height
  ph.writeUInt32BE(DPI,    16);  // DPI X
  ph.writeUInt32BE(DPI,    20);  // DPI Y
  // bytes 24-31: reserved (0)

  // PackBits-encoded pixel rows
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(packBitsEncodeRow(grayPixels.subarray(y * width, y * width + width)));
  }

  return Buffer.concat([magic, pageCount, ph, ...rows]);
}

// ── IPP request ───────────────────────────────────────────────────────────────
function ippAttr(tag, name, value) {
  const n = Buffer.from(name,  'utf8');
  const v = Buffer.from(value, 'utf8');
  const b = Buffer.alloc(1 + 2 + n.length + 2 + v.length);
  let o = 0;
  b[o++] = tag;
  b.writeUInt16BE(n.length, o); o += 2; n.copy(b, o); o += n.length;
  b.writeUInt16BE(v.length, o); o += 2; v.copy(b, o);
  return b;
}
function buildIppRequest(docBytes, mimeType) {
  const rid = Buffer.alloc(4); rid.writeUInt32BE(1);
  return Buffer.concat([
    Buffer.from([0x01, 0x01, 0x00, 0x02]), rid,
    Buffer.from([0x01]),
    ippAttr(0x47, 'attributes-charset',          'utf-8'),
    ippAttr(0x48, 'attributes-natural-language', 'en'),
    ippAttr(0x45, 'printer-uri',                 PRINTER_URI),
    ippAttr(0x49, 'document-format',             mimeType),
    Buffer.from([0x03]),
    docBytes,
  ]);
}
function sendIpp(body) {
  return new Promise((resolve) => {
    const req = https.request(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length },
      timeout: 120000,
      rejectUnauthorized: false,
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error',   e  => resolve({ status: 0, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
    req.write(body); req.end();
  });
}
async function tryPrint(docBytes, mimeType) {
  process.stdout.write(`  Trying mime=${mimeType} ... `);
  const resp = await sendIpp(buildIppRequest(docBytes, mimeType));
  if (resp.status === 200 && resp.body.length >= 4) {
    const s = (resp.body[2] << 8) | resp.body[3];
    if (s < 0x0400) { console.log('SUCCESS ✓'); return true; }
    console.log(`IPP error 0x${s.toString(16)}`);
  } else {
    console.log(`HTTP ${resp.status} ${resp.error || ''}`);
  }
  return false;
}

// ── Nearest-neighbour resize ──────────────────────────────────────────────────
function resizeNN(src, sw, sh, dw, dh) {
  const dst = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(Math.floor(y * sh / dh), sh - 1);
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(Math.floor(x * sw / dw), sw - 1);
      const si = (sy * sw + sx) * 4, di = (y * dw + x) * 4;
      dst[di] = src[si]; dst[di+1] = src[si+1]; dst[di+2] = src[si+2]; dst[di+3] = src[si+3];
    }
  }
  return dst;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const filePath = process.argv[2];
  let grayPixels;

  if (!filePath) {
    console.log(`\nNo file — half-black test pattern (top=black, bottom=white)`);
    console.log(`  Page: ${A4_W} × ${A4_H} at ${DPI} DPI\n`);
    grayPixels = new Uint8Array(A4_W * A4_H).fill(255);
    for (let y = 0; y < Math.floor(A4_H / 2); y++)
      grayPixels.fill(0, y * A4_W, y * A4_W + A4_W);

  } else {
    if (!fs.existsSync(filePath)) { console.error('File not found: ' + filePath); process.exit(1); }
    let jpeg;
    try { jpeg = require('jpeg-js'); }
    catch { console.error('Run: npm install jpeg-js'); process.exit(1); }

    console.log('\nLoading: ' + filePath);
    const raw = jpeg.decode(fs.readFileSync(filePath), { useTArray: true });
    console.log(`  Original: ${raw.width} × ${raw.height}`);

    const scale = Math.min(A4_W / raw.width, A4_H / raw.height);
    const sw = Math.round(raw.width * scale), sh = Math.round(raw.height * scale);
    console.log(`  Scaled:   ${sw} × ${sh}  (factor ${scale.toFixed(3)})`);

    const scaled = resizeNN(raw.data, raw.width, raw.height, sw, sh);
    const canvas = new Uint8Array(A4_W * A4_H * 4).fill(255);
    const ox = Math.floor((A4_W - sw) / 2), oy = Math.floor((A4_H - sh) / 2);
    for (let y = 0; y < sh; y++)
      canvas.set(scaled.subarray(y*sw*4, y*sw*4+sw*4), (oy+y)*A4_W*4+ox*4);

    grayPixels = new Uint8Array(A4_W * A4_H);
    let dark = 0;
    for (let i = 0; i < A4_W * A4_H; i++) {
      const g = Math.round(0.299*canvas[i*4] + 0.587*canvas[i*4+1] + 0.114*canvas[i*4+2]);
      grayPixels[i] = g;
      if (g < 128) dark++;
    }
    console.log(`  Dark pixels: ${dark.toLocaleString()} / ${(A4_W*A4_H).toLocaleString()} (${(dark/(A4_W*A4_H)*100).toFixed(1)}%)\n`);
  }

  console.log('  Building URF document...');
  const urfDoc = buildUrfDocument(grayPixels, A4_W, A4_H);
  console.log(`  URF size: ${(urfDoc.length/1024/1024).toFixed(1)} MB\n`);

  // Try image/urf first (printer's preferred format), then octet-stream fallback
  const ok = await tryPrint(urfDoc, 'image/urf')
          || await tryPrint(urfDoc, 'application/octet-stream');

  if (!ok) console.log('\n  Both MIME types failed.\n');
  else      console.log('\n  Watch the printer — it should start printing.\n');
}
main().catch(e => { console.error(e.message); process.exit(1); });
