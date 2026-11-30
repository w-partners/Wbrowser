// media.js — get a file ready to upload: metadata off, pixels untouched, a plain name.
//
// 🔴 A photo carries where and when it was taken and on what. The bytes of the picture itself are
//    copied as they are — nothing is re-encoded, resized or altered to look like another file.
const fs = require('fs');
const path = require('path');

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const bad = (m) => { const e = new Error(`upload: ${m}`); e.status = 422; throw e; };

function kindOf(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(PNG_SIG)) return 'png';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.length > 12 && b.toString('latin1', 4, 8) === 'ftyp') {
    return /^(heic|heix|heim|heis|hevc|hevx|hevm|hevs|mif1|msf1|avif|avis)/.test(b.toString('latin1', 8, 12)) ? 'heif' : 'video';
  }
  if (/^(II\*\0|MM\0\*)/.test(b.toString('latin1', 0, 4))) return 'tiff';
  return 'other';
}

// The EXIF orientation (1–8), or 1. Without it a phone photo would come out sideways.
function orientation(tiff) {
  try {
    const le = tiff.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
    const ifd = u32(4);
    for (let i = 0; i < u16(ifd); i += 1) {
      const o = ifd + 2 + i * 12;
      if (u16(o) === 0x0112) { const v = u16(o + 8); return v >= 1 && v <= 8 ? v : 1; }
    }
  } catch { /* a damaged EXIF block has no orientation to keep */ }
  return 1;
}
function orientationTiff(v) {
  const t = Buffer.alloc(26);
  t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(8, 4); t.writeUInt16BE(1, 8);
  t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(v, 18);
  return t;
}

function cleanJpeg(b) {
  const out = [b.subarray(0, 2)];
  let o = 2; let turn = 1;
  for (;;) {
    while (b[o] === 0xff && b[o + 1] === 0xff) o += 1;         // fill bytes
    if (o + 4 > b.length || b[o] !== 0xff) bad('damaged JPEG');
    const m = b[o + 1];
    if (m === 0xda) break;                                     // the picture starts here
    const end = o + 2 + b.readUInt16BE(o + 2);
    if (end > b.length) bad('damaged JPEG');
    const body = b.subarray(o + 4, end);
    if (m === 0xe1 && body.toString('latin1', 0, 6) === 'Exif\0\0') turn = orientation(body.subarray(6));
    // Keep what decodes the picture: JFIF, ICC colour, Adobe colour transform, and every non-APP segment but comments.
    const icc = m === 0xe2 && body.toString('latin1', 0, 11) === 'ICC_PROFILE';
    const app = m >= 0xe0 && m <= 0xef;
    if ((!app && m !== 0xfe) || m === 0xe0 || m === 0xee || icc) out.push(b.subarray(o, end));
    o = end;
  }
  if (turn !== 1) {
    const t = orientationTiff(turn);
    const h = Buffer.from([0xff, 0xe1, 0, 0]); h.writeUInt16BE(2 + 6 + t.length, 2);
    out.splice(1, 0, h, Buffer.from('Exif\0\0', 'latin1'), t);
  }
  // 🔴 Stop at the end marker: phones append a second picture or a clip after it, with its own EXIF.
  let e = o;
  for (;;) {
    e = b.indexOf(0xff, e);
    if (e < 0 || e + 1 >= b.length) bad('damaged JPEG');
    const m = b[e + 1];
    if (m === 0xd9) { e += 2; break; }
    if (m === 0 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) { e += m === 0xff ? 1 : 2; continue; }
    if (e + 4 > b.length) bad('damaged JPEG');
    e += 2 + b.readUInt16BE(e + 2);                            // a later scan's tables/header
  }
  out.push(b.subarray(o, e));
  return Buffer.concat(out);
}

function cleanPng(b) {
  const out = [b.subarray(0, 8)];
  for (let o = 8; ;) {
    if (o + 12 > b.length) bad('damaged PNG');
    const type = b.toString('latin1', o + 4, o + 8);
    const end = o + 12 + b.readUInt32BE(o);
    if (end > b.length) bad('damaged PNG');
    if (type === 'eXIf') {
      // A whole chunk with a CRC — kept only when it turns the picture.
      const v = orientation(b.subarray(o + 8, end - 4));
      if (v !== 1) bad('this PNG is turned by its EXIF block; save it upright (or as JPEG) and upload that');
    } else if (!['tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type) && !/^ca[A-Z]/.test(type)) out.push(b.subarray(o, end));
    if (type === 'IEND') return Buffer.concat(out);
    o = end;
  }
}

function cleanWebp(b) {
  const out = [];
  let picture = false;
  const stop = 8 + b.readUInt32LE(4);
  if (stop > b.length) bad('damaged WebP');
  for (let o = 12; o + 8 <= stop;) {
    const type = b.toString('latin1', o, o + 4);
    const len = b.readUInt32LE(o + 4);
    const end = o + 8 + len + (len % 2);
    if (o + 8 + len > b.length) bad('damaged WebP');
    if (/^VP8[ L]$|^ANMF$/.test(type)) picture = true;
    if (type === 'EXIF') {
      const x = b.subarray(o + 8, o + 8 + len);
      const tiff = x.toString('latin1', 0, 6) === 'Exif\0\0' ? x.subarray(6) : x;
      if (orientation(tiff) !== 1) bad('this WebP is turned by its EXIF block; save it upright and upload that');
    } else if (type !== 'XMP ') {
      const c = Buffer.from(b.subarray(o, Math.min(end, b.length)));
      if (type === 'VP8X') c[8] &= ~0x0c;                      // the "has EXIF / has XMP" bits
      out.push(c);
    }
    o = end;
  }
  if (!picture) bad('damaged WebP');
  const body = Buffer.concat(out);
  const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'); head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}

const CLEAN = { jpeg: cleanJpeg, png: cleanPng, webp: cleanWebp };
function clean(b) {
  const kind = kindOf(b);
  if (kind === 'heif' || kind === 'tiff') bad(`${kind === 'tiff' ? 'TIFF' : 'HEIC/AVIF'} metadata cannot be removed here — convert it to JPEG or PNG first`);
  return { kind, data: CLEAN[kind] ? CLEAN[kind](b) : b, cleaned: !!CLEAN[kind] };
}

// A file name a person would have. A machine-made one (a hash, a uuid, "tmp…") becomes photo-N.
function plainName(name, n) {
  const ext = path.extname(name).toLowerCase();
  const base = path.basename(name, path.extname(name)).normalize('NFC');
  const machine = /^(?:[0-9a-f]{12,}|[0-9a-f]{8}-[0-9a-f-]{27,}|tmp[\w-]*)$/i.test(base);
  // eslint-disable-next-line no-control-regex
  return (machine ? `photo-${n}` : base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80) || `file-${n}`) + ext;
}

// Write the cleaned copy into `dir` and describe it. The original is never touched.
function prepare(file, dir, n) {
  let st;
  try { st = fs.statSync(file); } catch { bad(`no such file: ${file}`); }
  if (!st.isFile()) bad(`not a file: ${file}`);
  const r = clean(fs.readFileSync(file));
  const out = path.join(dir, plainName(path.basename(file), n));
  fs.writeFileSync(out, r.data, { mode: 0o600, flag: 'wx' });
  return { path: out, name: path.basename(out), kind: r.kind, cleaned: r.cleaned, bytes: r.data.length };
}

module.exports = { clean, kindOf, orientation, orientationTiff, plainName, prepare };
