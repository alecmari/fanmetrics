'use strict';

// Tiny generated files for the Files engine tests (1.7, 2026-10-01). Every
// fixture is built in memory from these helpers, so no binary is checked in
// and each edge case is visible in the code that makes it.

const zlib = require('zlib');

// ---- ZIP (stored or deflated entries) -----------------------------------------
function zip(entries, { deflate = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(deflate ? 8 : 0, 8); lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(body.length, 18); lfh.writeUInt32LE(data.length, 22); lfh.writeUInt16LE(nameBuf.length, 26);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(deflate ? 8 : 0, 10); cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(body.length, 20); cdh.writeUInt32LE(data.length, 24); cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    locals.push(lfh, nameBuf, body);
    central.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const CT = '[Content_Types].xml';
function docx(text = 'Hello') {
  return zip([[CT, '<Types/>'], ['_rels/.rels', '<Relationships/>'],
    ['word/document.xml', `<w:document><w:body>${String(text).split('\n').map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`]], { deflate: true });
}
const xlsx = () => zip([[CT, '<Types/>'], ['xl/workbook.xml', '<workbook/>']]);
const pptx = () => zip([[CT, '<Types/>'], ['ppt/presentation.xml', '<p/>']]);
const pages = () => zip([['Index/Document.iwa', 'x'], ['Metadata/Properties.plist', 'x']]);
const keynote = () => zip([['Index/Document.iwa', 'x'], ['Index/Slide-1.iwa', 'x']]);
const plainZip = () => zip([['notes.txt', 'hi'], ['photo.jpg', 'x']]);
const epub = () => zip([['mimetype', 'application/epub+zip'], ['META-INF/container.xml', '<c/>']]);

// ---- OLE (Compound File) ------------------------------------------------------
function ole(streamName) {
  const b = Buffer.alloc(2048);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(b, 0);
  Buffer.from(streamName, 'utf16le').copy(b, 1024);
  return b;
}

/**
 * A real Compound File (v3, 512-byte sectors): header, data sectors, the
 * directory, FAT sectors and (past 109 FAT sectors) a DIFAT chain.
 * streams = [[name, Buffer]]. Streams are stored in the regular FAT (no
 * mini stream), which is all the sniffer reads.
 */
function cfb(streams) {
  const SEC = 512;
  const END = 0xfffffffe;
  const secs = (n) => Math.ceil(n / SEC);
  const chains = [];
  let next = 0;
  for (const [, data] of streams) { const n = Math.max(1, secs(data.length)); chains.push([next, n]); next += n; }
  const dirSecs = secs((streams.length + 1) * 128);
  const dirStart = next;
  next += dirSecs;
  let fatSecs = 1;
  let difatSecs = 0;
  for (;;) {
    const total = next + fatSecs + difatSecs;
    const f = Math.ceil(total / 128);
    const d = Math.max(0, Math.ceil((f - 109) / 127));
    if (f === fatSecs && d === difatSecs) break;
    fatSecs = f; difatSecs = d;
  }
  const fatStart = next;
  const difatStart = fatStart + fatSecs;
  const total = difatStart + difatSecs;
  const fat = new Uint32Array(fatSecs * 128).fill(0xffffffff);
  const link = (start, n) => { for (let i = 0; i < n; i += 1) fat[start + i] = i === n - 1 ? END : start + i + 1; };
  for (const [start, n] of chains) link(start, n);
  link(dirStart, dirSecs);
  for (let i = 0; i < fatSecs; i += 1) fat[fatStart + i] = 0xfffffffd;
  for (let i = 0; i < difatSecs; i += 1) fat[difatStart + i] = 0xfffffffc;
  const out = Buffer.alloc((total + 1) * SEC);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(out, 0);
  out.writeUInt16LE(0x3e, 0x18); out.writeUInt16LE(3, 0x1a); out.writeUInt16LE(0xfffe, 0x1c);
  out.writeUInt16LE(9, 0x1e); out.writeUInt16LE(6, 0x20);
  out.writeUInt32LE(fatSecs, 0x2c); out.writeUInt32LE(dirStart, 0x30); out.writeUInt32LE(4096, 0x38);
  out.writeUInt32LE(END, 0x3c); out.writeUInt32LE(0, 0x40);
  out.writeUInt32LE(difatSecs ? difatStart : END, 0x44); out.writeUInt32LE(difatSecs, 0x48);
  for (let i = 0; i < 109; i += 1) out.writeUInt32LE(i < fatSecs ? fatStart + i : 0xffffffff, 0x4c + i * 4);
  const at = (id) => (id + 1) * SEC;
  streams.forEach(([, data], i) => data.copy(out, at(chains[i][0])));
  const entry = (k, name, type, start, size) => {
    const o = at(dirStart) + k * 128;
    out.write(name, o, 'utf16le');
    out.writeUInt16LE((name.length + 1) * 2, o + 0x40);
    out[o + 0x42] = type;
    out.writeUInt32LE(0xffffffff, o + 0x44); out.writeUInt32LE(0xffffffff, o + 0x48); out.writeUInt32LE(0xffffffff, o + 0x4c);
    out.writeUInt32LE(start, o + 0x74); out.writeUInt32LE(size, o + 0x78);
  };
  entry(0, 'Root Entry', 5, END, 0);
  streams.forEach(([name, data], i) => entry(i + 1, name, 2, chains[i][0], data.length));
  for (let i = 0; i < fat.length; i += 1) out.writeUInt32LE(fat[i], at(fatStart) + i * 4);
  for (let d = 0; d < difatSecs; d += 1) {
    const o = at(difatStart + d);
    for (let i = 0; i < 127; i += 1) { const k = 109 + d * 127 + i; out.writeUInt32LE(k < fatSecs ? fatStart + k : 0xffffffff, o + i * 4); }
    out.writeUInt32LE(d + 1 < difatSecs ? difatStart + d + 1 : END, o + 127 * 4);
  }
  return out;
}

/** Legacy Word / Excel / PowerPoint as real Compound Files, optionally password-protected. */
function legacyOffice(kind, { encrypted = false, padBytes = 0 } = {}) {
  const streams = [];
  if (kind === 'doc') {
    const fib = Buffer.alloc(4096);
    fib.writeUInt16LE(0xa5ec, 0);
    fib.writeUInt16LE(encrypted ? 0x0100 : 0, 0x0a);
    streams.push(['WordDocument', fib]);
  } else if (kind === 'xls') {
    const wb = Buffer.alloc(4096);
    let p = 0;
    const rec = (type, len) => { wb.writeUInt16LE(type, p); wb.writeUInt16LE(len, p + 2); p += 4 + len; };
    rec(0x0809, 16); // BOF
    if (encrypted) rec(0x002f, 54); // FILEPASS
    rec(0x000a, 0); // EOF
    streams.push(['Workbook', wb]);
  } else {
    streams.push(['PowerPoint Document', Buffer.alloc(4096)]);
    if (encrypted) streams.push(['EncryptedSummary', Buffer.alloc(512)]);
  }
  if (padBytes) streams.unshift(['Pictures', Buffer.alloc(padBytes, 0x41)]);
  return cfb(streams);
}

// ---- PDF ------------------------------------------------------------------------
function pdf(text = 'Hello', { encrypt = false, truncate = false, flate = true, pad = 0 } = {}) {
  const content = Buffer.from(`BT /F1 12 Tf 72 712 Td (${text.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`, 'latin1');
  const body = flate ? zlib.deflateSync(content) : content;
  const parts = [
    Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n', 'latin1'),
    Buffer.from('2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n'),
    Buffer.from(`4 0 obj << /Length ${body.length}${flate ? ' /Filter /FlateDecode' : ''} >>\nstream\n`),
    body,
    Buffer.from('\nendstream\nendobj\n'),
  ];
  if (pad) parts.push(Buffer.from(`% ${'x'.repeat(pad)}\n`));
  // encrypt: true = a user password (the empty password can't open it: /U
  // doesn't match); 'unknown' = an encryption dictionary the check can't use.
  // Real owner-only and user-password PDFs live in tests/fixtures/files/pdf/.
  if (encrypt === 'unknown') parts.push(Buffer.from('5 0 obj << /Filter /Standard /V 2 /R 3 >> endobj\n'));
  else if (encrypt) parts.push(Buffer.from(`5 0 obj << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >> endobj\n`));
  const id = encrypt ? ` /ID [<${'33'.repeat(16)}> <${'33'.repeat(16)}>]` : '';
  parts.push(Buffer.from(`trailer << /Root 1 0 R${encrypt ? ' /Encrypt 5 0 R' : ''}${id} >>\nstartxref\n0\n`));
  if (!truncate) parts.push(Buffer.from('%%EOF\n'));
  return Buffer.concat(parts);
}

// ---- images ---------------------------------------------------------------------
function png(w = 1, h = 1) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc(h * (1 + 3)))), chunk('IEND', Buffer.alloc(0))]);
}

// TIFF/EXIF block with DateTimeOriginal (little-endian).
function exifTiff(date) {
  const str = Buffer.from(`${date}\0`, 'latin1'); // 'YYYY:MM:DD HH:MM:SS\0' = 20 bytes
  const b = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 12 + 4 + str.length);
  b.write('II', 0, 'latin1'); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  b.writeUInt16LE(1, 8); // IFD0: one entry
  b.writeUInt16LE(0x8769, 10); b.writeUInt16LE(4, 12); b.writeUInt32LE(1, 14); b.writeUInt32LE(26, 18);
  b.writeUInt32LE(0, 22);
  b.writeUInt16LE(1, 26); // Exif IFD at 26
  b.writeUInt16LE(0x9003, 28); b.writeUInt16LE(2, 30); b.writeUInt32LE(str.length, 32); b.writeUInt32LE(44, 36);
  b.writeUInt32LE(0, 40);
  str.copy(b, 44);
  return b;
}

function jpeg({ w = 640, h = 480, date = null } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (date) {
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifTiff(date)]);
    const hdr = Buffer.from([0xff, 0xe1, 0, 0]); hdr.writeUInt16BE(payload.length + 2, 2);
    parts.push(hdr, payload);
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7);
  parts.push(sof, Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

const gif = () => Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
function webp(w = 10, h = 10) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(22, 4); b.write('WEBPVP8X', 8, 'latin1');
  b.writeUInt32LE(10, 16); b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
  return b;
}
const tiff = (date) => (date ? exifTiff(date) : Buffer.from('II*\0\x08\0\0\0\0\0\0\0\0\0', 'latin1'));
function ftyp(major, compat = [], extra = Buffer.alloc(0)) {
  const brands = Buffer.from([major, '\0\0\0\0', ...compat].join(''), 'latin1');
  const box = Buffer.alloc(8); box.writeUInt32BE(8 + brands.length); box.write('ftyp', 4, 'latin1');
  return Buffer.concat([box, brands, extra, Buffer.alloc(32)]);
}
function heic(w = 3024, h = 4032) {
  const ispe = (W, H) => { const b = Buffer.alloc(20); b.writeUInt32BE(20); b.write('ispe', 4, 'latin1'); b.writeUInt32BE(W, 12); b.writeUInt32BE(H, 16); return b; };
  return ftyp('heic', ['mif1', 'heic'], Buffer.concat([ispe(512, 512), ispe(w, h)]));
}

module.exports = { zip, docx, xlsx, pptx, pages, keynote, plainZip, epub, ole, cfb, legacyOffice, pdf, png, jpeg, gif, webp, tiff, ftyp, heic, exifTiff };
