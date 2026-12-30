// The automatic watching of a page's video/audio: when it starts, what it says, what it never does.
const test = require('node:test');
const assert = require('node:assert');
const mw = require('../mediawatch');

const page = (o) => ({ url: 'https://a.com/post/1', og: '', element: null, src: null, ...o });
const tick = () => new Promise((r) => { setTimeout(r, 5); });

test('starts for a player or a page declared as video/music, not for lists, profiles or plain pages', () => {
  assert.ok(mw.worthIt(page({ element: 'video' })));
  assert.ok(mw.worthIt(page({ element: 'audio' })));
  assert.ok(mw.worthIt(page({ og: 'video.other' })));
  assert.ok(mw.worthIt(page({ og: 'music.song' })));
  assert.ok(!mw.worthIt(page({})));
  assert.ok(!mw.worthIt(page({ og: 'article' })));
  assert.ok(!mw.worthIt(page({ og: 'profile', element: 'video' })));
  for (const u of ['https://x.com/home', 'https://youtube.com/', 'https://www.youtube.com/results?q=a']) {
    assert.ok(!mw.worthIt(page({ url: u, element: 'video' })), u);
  }
  assert.ok(!mw.worthIt(page({ url: 'chrome://newtab', element: 'video' })));
});

test('a public page cannot point it at this machine or its network', () => {
  for (const s of ['http://127.0.0.1:9400/x.mp4', 'http://localhost/x', 'http://100.80.1.1/x', 'http://192.168.0.2/x', 'http://[::1]/x']) {
    assert.strictEqual(mw.safeSrc(page({ src: s })), null, s);
  }
  assert.ok(mw.safeSrc(page({ src: 'https://cdn.com/x.mp4' })));
  assert.ok(mw.safeSrc(page({ url: 'http://127.0.0.1:1/p', src: 'http://127.0.0.1:1/x.mp4' })));
});

test('runs once per page, gives the result once, and `wb video` gets it without a second run', async () => {
  let runs = 0; let finish;
  const run = () => { runs += 1; return new Promise((r) => { finish = r; }); };
  const p = page({ url: 'https://a.com/once', element: 'video' });
  const job = mw.start(p, run);
  await tick();
  assert.strictEqual(mw.report(job).state, 'running');
  assert.strictEqual(mw.start({ ...p, url: `${p.url}#t=1` }, run), job);
  const waiting = mw.get(p.url, {}, run);
  finish({ title: 'T', frames: [] });
  assert.strictEqual((await waiting).title, 'T');
  assert.strictEqual(runs, 1);
  assert.strictEqual(mw.report(job).video, undefined, 'already handed over by wb video');
});

test('a read after it is ready carries the result one time', async () => {
  const segments = Array.from({ length: 50 }, (_, i) => ({ start: i, text: 'w' }));
  const job = mw.start(page({ url: 'https://a.com/read' }), async () => ({ title: 'R', transcript: { segments } }));
  await job.promise;
  const { video } = mw.report(job);
  assert.strictEqual(video.title, 'R');
  assert.strictEqual(video.transcript.segments.length, 40);
  assert.strictEqual(video.transcript.total, 50);
  assert.deepStrictEqual(mw.report(job), { state: 'done', url: 'https://a.com/read' });
});

test('a failure and a skip say why; asking by hand then runs it', async () => {
  const bad = mw.start(page({ url: 'https://a.com/bad' }), async () => { throw new Error('login needed'); });
  const long = mw.start(page({ url: 'https://a.com/long' }), async () => ({ skipped: '90 minutes long' }));
  await long.promise;
  assert.strictEqual(mw.report(bad).error, 'login needed');
  assert.strictEqual(mw.report(long).why, '90 minutes long');
  assert.strictEqual((await mw.get('https://a.com/long', {}, async () => ({ title: 'full' }))).title, 'full');
});

test('looking never breaks the read it follows', async () => {
  const r = await mw.look(async () => { throw new Error('context gone'); });
  assert.match(r.error, /context gone/);
  assert.strictEqual(await mw.look(async () => page({})), undefined);
});

test('captions become segments; a file without words is not a transcript', () => {
  const { readCaptions } = require('../video');
  const t = readCaptions(JSON.stringify({ events: [{ tStartMs: 0 },
    { tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: '안녕' }, { utf8: ' 하세요' }] }, { tStartMs: 3000, segs: [{ utf8: '\n' }] }] }), 'ko');
  assert.deepStrictEqual(t.segments, [{ start: 1.5, end: 3.5, text: '안녕 하세요' }]);
  assert.strictEqual(readCaptions('{"events":[]}', 'ko'), null);
});
