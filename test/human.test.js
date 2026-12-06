// human.js — the shape of the input stream is what bot defences score, so pin the shape.
const test = require('node:test');
const assert = require('assert');
const human = require('../human');
const identity = require('../identity');

test('mouse path ends exactly on the target, bends, and takes many steps', () => {
  const from = { x: 10, y: 10 }; const to = { x: 600, y: 400 };
  const p = human.mousePath(from, to);
  assert.ok(p.length >= 8, 'a teleport (1 step) is the tell we are avoiding');
  assert.deepStrictEqual({ x: p.at(-1).x, y: p.at(-1).y }, to);
  // Not a straight line: some point sits off the from→to line.
  const off = p.map(({ x, y }) => Math.abs((to.y - from.y) * x - (to.x - from.x) * y + to.x * from.y - to.y * from.x)
    / Math.hypot(to.x - from.x, to.y - from.y));
  assert.ok(Math.max(...off) > 1, 'path must curve');
  assert.ok(p.every((s) => s.wait > 0), 'each step takes time');
});

test('dwell 45–110ms and flight 35–145ms are separate log-normal draws, not an even beat', () => {
  const d = Array.from({ length: 4000 }, () => human.dwell());
  const f = Array.from({ length: 4000 }, () => human.flight());
  assert.ok(d.every((x) => x >= 45 && x <= 110) && f.every((x) => x >= 35 && x <= 145));
  assert.ok(new Set(f).size > 40, 'an even beat is a bot tell');
  // Log-normal, not uniform: most draws sit around the middle, the edges are thin.
  const share = (a, lo, hi) => a.filter((x) => x >= lo && x <= hi).length / a.length;
  assert.ok(share(f, 55, 95) > 0.5, `flight middle share ${share(f, 55, 95)}`);   // uniform would be ~0.36
  assert.ok(share(f, 35, 45) < 0.12, `flight low edge share ${share(f, 35, 45)}`);   // uniform would be ~0.09+
});

test('punctuation and line breaks pause 250–750ms, a blank line 1.5–4s, a letter not at all', () => {
  for (let i = 0; i < 200; i += 1) {
    for (const c of ['.', ',', '!', '\n']) { const p = human.pauseAfter(c, 'a'); assert.ok(p >= 250 && p <= 750); }
    const para = human.pauseAfter('\n', '\n'); assert.ok(para >= 1500 && para <= 4000);
  }
  assert.equal(human.pauseAfter('다', 'a'), 0);
});

test('latin typos are rare, a keyboard neighbour, never for Hangul', () => {
  let n = 0;
  for (let i = 0; i < 20000; i += 1) { const t = human.typoFor('a'); if (t) { n += 1; assert.ok('sq'.includes(t)); } }
  assert.ok(n > 200 && n < 700, `rate ~2%, got ${n}`);
  for (let i = 0; i < 2000; i += 1) assert.equal(human.typoFor('가'), null);
});

test('a Hangul syllable is built the way an IME builds it', () => {
  assert.deepStrictEqual(human.hangulSteps('한'), ['ㅎ', '하', '한']);
  assert.deepStrictEqual(human.hangulSteps('가'), ['ㄱ', '가']);
  assert.deepStrictEqual(human.hangulSteps('읽'), ['ㅇ', '이', '읽']);
  assert.equal(human.hangulSteps('a'), null);
  assert.equal(human.hangulSteps('ㅎ'), null);
});

test('typeText: keys held and spaced, Hangul composed then committed, long text not sped up', async () => {
  const log = [];
  const io = {
    key: async (ch, hold) => { log.push(['key', ch, hold]); },
    compose: async (t, hold) => { log.push(['compose', t, hold]); },
    commit: async (t) => { log.push(['commit', t]); },
  };
  // Count the time asked for instead of waiting it.
  let waited = 0;
  const orig = global.setTimeout;
  global.setTimeout = (fn, ms) => { waited += ms; return orig(fn, 0); };
  try {
    await human.typeText('ab 한.', io, { typos: false });
    assert.deepStrictEqual(log.map((x) => x.slice(0, 2)), [
      ['key', 'a'], ['key', 'b'], ['key', ' '], ['compose', 'ㅎ'], ['compose', '하'], ['compose', '한'], ['commit', '한'], ['key', '.']]);
    assert.ok(log.filter((x) => x[0] !== 'commit').every((x) => x[2] >= 45 && x[2] <= 110), 'every press is held');
    // No speed-up: 2,000 characters take what 2,000 keys take (≥ 35ms flight each), not 30s.
    waited = 0; log.length = 0;
    await human.typeText('x'.repeat(2000), io, { typos: false });
    assert.ok(waited >= 2000 * 35, `2,000 keys waited only ${waited}ms`);
    // Without compose (password field) Hangul goes as a key/text, not composed.
    log.length = 0;
    await human.typeText('한', { key: io.key }, { typos: false });
    assert.deepStrictEqual(log.map((x) => x.slice(0, 2)), [['key', '한']]);
  } finally { global.setTimeout = orig; }
});

test('typeText: CRLF is one Enter and still a paragraph pause; slips are held and backspaced', async () => {
  const orig = global.setTimeout; const waits = [];
  global.setTimeout = (fn, ms) => { waits.push(ms); return orig(fn, 0); };
  const origRandom = Math.random;
  try {
    const keys = [];
    await human.typeText('a\r\n\r\nb', { key: async (c, h) => keys.push([c, h]) }, { typos: false });
    assert.deepStrictEqual(keys.map((k) => k[0]), ['a', '\n', '\n', 'b']);
    assert.ok(waits.some((w) => w >= 1500 + 35), 'blank line between CRLF paragraphs pauses 1.5–4s');
    // Force a slip (random 0 < TYPO_RATE) → wrong key, held, then a held Backspace.
    keys.length = 0;
    Math.random = () => 0;
    await human.typeText('a', { key: async (c, h) => keys.push([c, h]) });
    Math.random = origRandom;
    assert.deepStrictEqual(keys.map((k) => k[0]), ['s', 'Backspace', 'a']);
    assert.ok(keys.every((k) => k[1] >= 45 && k[1] <= 110));
    // Hangul slip: a wrong final, then back to the open syllable, then the real one.
    const comp = [];
    Math.random = () => 0;
    await human.typeText('하', { key: async () => {}, compose: async (t) => comp.push(t), commit: async (t) => comp.push(`=${t}`) });
    Math.random = origRandom;
    assert.deepStrictEqual(comp, ['ㅎ', '하', '학', '하', '=하']);
  } finally { global.setTimeout = orig; Math.random = origRandom; }
});

test('the client waits longer for longer text', () => {
  assert.ok(human.typeBudgetMs(5000) >= 5000 * 0.6 * 1000);
});

test('click point lands inside the box, away from the edges', () => {
  const box = { x: 100, y: 200, width: 40, height: 20 };
  for (let i = 0; i < 100; i += 1) {
    const { x, y } = human.pointIn(box);
    assert.ok(x >= 112 && x <= 128 && y >= 206 && y <= 214);
  }
});

test('mobile switch only on m.* hosts', () => {
  assert.ok(identity.isMobileHost('https://m.example.com/products/1'));
  assert.ok(!identity.isMobileHost('https://www.example.com/'));
  assert.ok(!identity.isMobileHost('https://mail.google.com/'));
  assert.ok(!identity.isMobileHost('not a url'));
});

test('headless override removes the HeadlessChrome tell only', () => {
  const v = { major: '149', full: '149.0.7827.196', ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/149.0.0.0 Safari/537.36' };
  const d = identity.overrideFor('desktop', v);
  assert.ok(!/Headless/.test(d.userAgent) && /Chrome\/149/.test(d.userAgent));
  assert.ok(!d.userAgentMetadata.brands.some((b) => /Headless/.test(b.brand)));
  const m = identity.overrideFor('mobile', v);
  assert.ok(/Android/.test(m.userAgent) && m.userAgentMetadata.mobile === true);
});

test('brand list matches what Chrome 149 itself sends (measured)', () => {
  const b = identity.brands('149', '149.0.7827.196');
  assert.deepStrictEqual(b.brands, [
    { brand: 'Google Chrome', version: '149' }, { brand: 'Chromium', version: '149' }, { brand: 'Not)A;Brand', version: '24' }]);
  assert.deepStrictEqual(b.fullVersionList.map((x) => x.version), ['149.0.7827.196', '149.0.7827.196', '24.0.0.0']);
});

// A fake /json/version so switchTo runs its real logic.
const http = require('http');
function fakeCdp(ua) {
  return new Promise((res) => {
    const srv = http.createServer((q, r) => r.end(JSON.stringify({ Browser: 'Chrome/149.0.7827.196', 'User-Agent': ua })))
      .listen(0, '127.0.0.1', () => res({ base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() }));
  });
}
const HEADED = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
const HEADLESS = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/149.0.0.0 Safari/537.36';

test('switchTo: phone on m., back to desktop after, nothing on a plain headed goto', async () => {
  const cdp = await fakeCdp(HEADED);
  try {
    const calls = []; const send = async (m, p) => { calls.push([m, p]); };
    assert.strictEqual((await identity.switchTo(send, 'https://www.example.com/', cdp.base, null)).mode, null);
    assert.strictEqual(calls.length, 0, 'a headed desktop goto must not touch the tab');
    assert.strictEqual((await identity.switchTo(send, 'https://m.example.com/', cdp.base, null)).mode, 'mobile');
    assert.ok(calls.some(([m, p]) => m === 'Emulation.setDeviceMetricsOverride' && p.mobile));
    calls.length = 0;
    assert.strictEqual((await identity.switchTo(send, 'https://www.example.com/', cdp.base, 'mobile')).mode, null);
    assert.deepStrictEqual(calls.map(([m]) => m), ['Emulation.clearDeviceMetricsOverride', 'Emulation.setTouchEmulationEnabled', 'Emulation.setUserAgentOverride']);
    assert.strictEqual(calls[2][1].userAgent, '', 'the UA override is cleared');
  } finally { cdp.close(); }
});

test('switchTo: headless gets its own UA minus the HeadlessChrome tell', async () => {
  const cdp = await fakeCdp(HEADLESS);
  try {
    const calls = []; const send = async (m, p) => { calls.push([m, p]); };
    assert.strictEqual((await identity.switchTo(send, 'https://www.example.com/', cdp.base, null)).mode, 'desktop');
    const ua = calls.find(([m]) => m === 'Emulation.setUserAgentOverride')[1];
    assert.strictEqual(ua.userAgent, HEADLESS.replace('HeadlessChrome/', 'Chrome/'));
    assert.strictEqual(ua.userAgentMetadata.platform, 'Linux');
  } finally { cdp.close(); }
});

test('launch refuses a proxy it cannot use, before starting anything', () => {
  const { spawnSync } = require('child_process');
  const path = require('path');
  const run = (proxy) => spawnSync(process.execPath, [path.join(__dirname, '..', 'launch.js')], {
    env: { ...process.env, WBROWSER_PROXY: proxy, WBROWSER_CDP_PORT: '1' }, encoding: 'utf8', timeout: 20000 });
  const creds = run('http://user:pass@127.0.0.1:8000');
  assert.strictEqual(creds.status, 1); assert.match(creds.stderr, /username\/password/);
  const bad = run('ftp://127.0.0.1:21');
  assert.strictEqual(bad.status, 1); assert.match(bad.stderr, /not a proxy URL/);
});

test('headless override carries the full hint set (measured on Chrome 149 Linux)', async () => {
  const cdp = await fakeCdp(HEADLESS);
  try {
    const calls = []; await identity.switchTo(async (m, p) => { calls.push([m, p]); }, 'https://www.example.com/', cdp.base, null);
    const md = calls.find(([m]) => m === 'Emulation.setUserAgentOverride')[1].userAgentMetadata;
    assert.deepStrictEqual({ a: md.architecture, b: md.bitness, v: md.platformVersion, w: md.wow64, f: md.formFactors },
      { a: 'x86', b: '64', v: '', w: false, f: ['Desktop'] });
  } finally { cdp.close(); }
});

test('headless on a system whose hints we cannot reproduce: no invented UA, but a phone is still undone', async () => {
  const cdp = await fakeCdp('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/149.0.0.0 Safari/537.36');
  try {
    const calls = []; const send = async (m, p) => { calls.push([m, p]); };
    const r = await identity.switchTo(send, 'https://www.example.com/', cdp.base, null);
    assert.strictEqual(r.mode, null); assert.match(r.note, /cannot be reproduced/);
    assert.strictEqual(calls.length, 0, 'nothing set from a clean tab');
    const back = await identity.switchTo(send, 'https://www.example.com/', cdp.base, 'mobile');
    assert.strictEqual(back.mode, null);
    assert.deepStrictEqual(calls.map(([m]) => m), ['Emulation.clearDeviceMetricsOverride', 'Emulation.setTouchEmulationEnabled', 'Emulation.setUserAgentOverride']);
    assert.strictEqual(calls[2][1].userAgent, '', 'the phone UA is cleared, not replaced with an invented one');
  } finally { cdp.close(); }
});

test('a switch that failed halfway is re-applied in full next time', async () => {
  const cdp = await fakeCdp(HEADED);
  try {
    const calls = [];
    let fail = true;
    const session = { send: async (m, p) => { calls.push(m); if (fail && m === 'Emulation.setDeviceMetricsOverride') throw new Error('tab closing'); } };
    const page = { context: () => ({ newCDPSession: async () => session }) };
    await assert.rejects(identity.apply(page, 'https://m.example.com/', cdp.base));
    fail = false; calls.length = 0;
    assert.strictEqual((await identity.apply(page, 'https://www.example.com/', cdp.base)).mode, null);
    assert.ok(calls.includes('Emulation.setUserAgentOverride'), 'the half-set mobile UA must be cleared');
    assert.ok(calls.includes('Emulation.clearDeviceMetricsOverride'));
  } finally { cdp.close(); }
});
