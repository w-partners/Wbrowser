const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.WBROWSER_FINGERPRINT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-fp-'));
const fp = require('../fingerprint');

const A = { timezone: 'Asia/Seoul', languages: 'ko-KR,ko', platform: 'Win32', renderer: 'ANGLE (NVIDIA)' };
const CDP = 'http://127.0.0.1:9';

test('the first look is recorded, a later difference is said until the record is removed', () => {
  assert.deepStrictEqual(fp.check(CDP, A).warnings, []);
  assert.deepStrictEqual(fp.check(CDP, A).warnings, []);
  for (let i = 0; i < 2; i += 1) assert.match(fp.check(CDP, { ...A, timezone: 'UTC' }).warnings.join(), /timezone changed: Asia\/Seoul → UTC/);
});

test('software rendering and an unmet timezone or language are said', () => {
  assert.match(fp.compare({ ...A, renderer: 'Google SwiftShader' }, null).join(), /in software/);
  assert.match(fp.compare(A, null, { tz: 'UTC', lang: 'en-US' }).join(), /WBROWSER_TZ.*WBROWSER_LANG/);
});

test('no WebGL and software WebGL are the same thing: no real GPU', () => {
  assert.ok(fp.software({ renderer: 'none' }) && fp.software({ renderer: 'ANGLE (Google, SwiftShader Device)' }));
  assert.ok(!fp.software({ renderer: 'ANGLE (NVIDIA GeForce RTX 3060)' }) && !fp.software(null));
});
