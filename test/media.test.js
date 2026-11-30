const test = require('node:test');
const assert = require('node:assert');
const media = require('../media');

const seg = (m, body) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
const exif = (v) => Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), media.orientationTiff(v), Buffer.from('GPS-SECRET')]);
const scan = Buffer.concat([seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd0, 4])]);
const jpeg = (v) => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, Buffer.from('JFIF\0')), seg(0xe1, exif(v)), seg(0xfe, Buffer.from('COMMENT')),
  seg(0xe2, Buffer.from('ICC_PROFILE\0x')), seg(0xe2, Buffer.from('MPF\0')), seg(0xdb, Buffer.alloc(65)), scan, Buffer.from([0xff, 0xd9]), Buffer.from('TRAILER-GPS')]);

test('jpeg: metadata and what trails the picture go, picture and colour stay', () => {
  const { data, cleaned } = media.clean(jpeg(1));
  assert.ok(cleaned);
  for (const s of ['GPS', 'COMMENT', 'MPF', 'Exif']) assert.ok(!data.includes(s), s);
  for (const s of ['JFIF', 'ICC_PROFILE']) assert.ok(data.includes(s), s);
  assert.ok(data.includes(scan));
  assert.deepStrictEqual(media.clean(data).data, data);
});

test('jpeg: a turned photo stays turned, with nothing else of its EXIF', () => {
  const { data } = media.clean(jpeg(6));
  assert.ok(!data.includes('GPS'));
  assert.strictEqual(media.orientation(data.subarray(data.indexOf('Exif\0\0', 0, 'latin1') + 6)), 6);
});

test('png and webp: metadata chunks go', () => {
  const chunk = (t, b) => { const h = Buffer.alloc(8); h.writeUInt32BE(b.length, 0); h.write(t, 4, 'latin1'); return Buffer.concat([h, b, Buffer.alloc(4)]); };
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', Buffer.from('GPS')), chunk('IDAT', Buffer.from('PIX')), chunk('IEND', Buffer.alloc(0)), Buffer.from('GPS')]);
  const p = media.clean(png).data;
  assert.ok(!p.includes('GPS') && p.includes('PIX'));
  const c = (t, b) => { const h = Buffer.alloc(8); h.write(t, 0, 'latin1'); h.writeUInt32LE(b.length, 4); return Buffer.concat([h, b, Buffer.alloc(b.length % 2)]); };
  const body = Buffer.concat([c('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), c('VP8 ', Buffer.from('PIX')), c('EXIF', Buffer.from('GPS')), c('XMP ', Buffer.from('GPS'))]);
  const h = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'); h.writeUInt32LE(body.length + 4, 4);
  const w = media.clean(Buffer.concat([h, body])).data;
  assert.ok(!w.includes('GPS') && w.includes('PIX'));
  assert.strictEqual(w[20] & 0x0c, 0);
  assert.strictEqual(w.readUInt32LE(4), w.length - 8);
});

test('what cannot be cleaned is refused, a damaged picture too; other files pass as they are', () => {
  assert.throws(() => media.clean(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1')), /convert it/);
  assert.throws(() => media.clean(jpeg(1).subarray(0, 40)), /damaged/);
  assert.throws(() => media.clean(Buffer.from('\0\0\0\x18ftypheis\0\0\0\0', 'latin1')), /convert it/);
  assert.throws(() => media.clean(Buffer.from('RIFF\0\0\0\0WEBPxx', 'latin1')), /damaged/);
  const pdf = Buffer.from('%PDF-1.7 ...');
  assert.deepStrictEqual(media.clean(pdf), { kind: 'other', data: pdf, cleaned: false });
});

test('names', () => {
  assert.strictEqual(media.plainName('우리집 고양이.JPG', 1), '우리집 고양이.jpg');
  assert.strictEqual(media.plainName('9f86d081884c7d659a2feaa0c55ad015.png', 2), 'photo-2.png');
});
