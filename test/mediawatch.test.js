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
  // Not knowing whether there is media (the page was navigating) is not a failed analysis.
  assert.strictEqual(await mw.look(async () => { throw new Error('context gone'); }), undefined);
  assert.strictEqual(await mw.look(async () => page({})), undefined);
});

test('names on the local network are private too', () => {
  for (const s of ['http://nas/x.mp4', 'http://printer.local/x', 'http://metadata.google.internal/x',
    'http://nas./x', 'http://printer.local./x', 'http://metadata.google.internal./x']) {
    assert.strictEqual(mw.safeSrc(page({ src: s })), null, s);
  }
});

test('a failed clip is tried again later, not on every read and not never', async () => {
  let runs = 0;
  const run = async () => { runs += 1; throw new Error('network'); };
  const p = page({ url: 'https://a.com/flaky' });
  const job = mw.start(p, run);
  await job.promise;
  assert.strictEqual(mw.start(p, run), job, 'not retried at once');
  job.at -= 3600000;
  const again = mw.start(p, run);
  await again.promise;
  assert.notStrictEqual(again, job);
  assert.strictEqual(runs, 2);
});

test('only a few clips wait in line; the rest are skipped, not queued for hours', async () => {
  const hold = []; const run = () => new Promise((r) => hold.push(r));
  const started = [1, 2, 3, 4].map((i) => mw.start(page({ url: `https://a.com/feed${i}` }), run));
  assert.strictEqual(started[3].state, 'skipped');
  assert.match(mw.report(started[3]).why, /in line/);
  for (let i = 0; i < 3; i += 1) { while (!hold[i]) await tick(); hold[i]({ frames: [] }); await started[i].promise; }
});

test('an automatic run starts only on a known length under the limit', () => {
  const { autoSkip } = require('../video');
  assert.strictEqual(autoSkip({ seconds: 120 }, 600), null);
  assert.match(autoSkip({ seconds: null }, 600), /not known/);
  assert.match(autoSkip({ seconds: NaN }, 600), /not known/);
  assert.match(autoSkip({ seconds: 900 }, 600), /15 minutes/);
  assert.match(autoSkip({ seconds: 60, live: true }, 600), /live/);
});

test('a half-done result is run again when asked, not kept', async () => {
  let runs = 0;
  const run = async () => { runs += 1; return { title: 'N', frames: [], note: 'ffmpeg is missing' }; };
  await mw.get('https://a.com/half', {}, run);
  await mw.get('https://a.com/half', {}, run);
  assert.strictEqual(runs, 2);
  const gone = async () => { runs += 1; return { title: 'A', frames: [], dir: '/nonexistent/wbauto-x' }; };
  await mw.get('https://a.com/swept', {}, gone);
  await mw.get('https://a.com/swept', {}, gone);
  assert.strictEqual(runs, 4, 'an audio-only result whose folder was swept is analysed again');
});

test('a missing tool is kept only while it is missing; a failure is never kept', async () => {
  const none = { have: async () => false, haveWhisper: async () => false };
  const all = { have: async () => true, haveWhisper: async () => true };
  const lacking = { frames: [], transcriptError: 'faster-whisper is not installed', soundsError: 'earshot is not installed' };
  assert.strictEqual(await mw.reusable(lacking, none), true);
  assert.strictEqual(await mw.reusable(lacking, { ...none, haveWhisper: all.haveWhisper }), false, 'whisper installed since');
  assert.strictEqual(await mw.reusable(lacking, { ...none, have: all.have }), false, 'earshot installed since');
  assert.strictEqual(await mw.reusable({ frames: [], transcriptError: 'local transcription failed: killed' }, all), false);
  assert.strictEqual(await mw.reusable({ frames: [], soundsError: 'sound analysis failed: x' }, none), false);
  assert.strictEqual(await mw.reusable({ frames: [] }, none), true);
});

test('the length the player knows is handed to the run', async () => {
  let got;
  const job = mw.start(page({ url: 'https://a.com/len', element: 'video', seconds: 42 }), async (u, o) => { got = o; return { frames: [] }; });
  await job.promise;
  assert.strictEqual(got.seconds, 42);
});

test('a run by hand counts, and swept frames are not handed out', async () => {
  const fs = require('fs'); const path = require('path'); const os = require('os');
  const frame = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mwtest-')), 'kf.jpg');
  fs.writeFileSync(frame, '');
  let runs = 0; const run = async () => { runs += 1; return { title: 'H', frames: [frame] }; };
  await mw.get('https://a.com/hand', {}, run);
  const job = mw.start(page({ url: 'https://a.com/hand' }), run);
  assert.strictEqual(job.state, 'done', 'the read does not download it again');
  fs.rmSync(path.dirname(frame), { recursive: true, force: true });
  await mw.get('https://a.com/hand', {}, run);
  assert.strictEqual(runs, 2, 'frames gone → analysed again');
});

test('captions become segments; a file without words is not a transcript', () => {
  const { readCaptions } = require('../video');
  const t = readCaptions(JSON.stringify({ events: [{ tStartMs: 0 },
    { tStartMs: 1500, dDurationMs: 2000, segs: [{ utf8: '안녕' }, { utf8: ' 하세요' }] }, { tStartMs: 3000, segs: [{ utf8: '\n' }] }] }), 'ko');
  assert.deepStrictEqual(t.segments, [{ start: 1.5, end: 3.5, text: '안녕 하세요' }]);
  assert.strictEqual(readCaptions('{"events":[]}', 'ko'), null);
});

// Real tools, real file: the player said 5 s, the file is 30 s — the automatic run must stop on the file.
const video = require('../video');
const haveTools = ['yt-dlp', 'ffmpeg', 'ffprobe'].every((b) => video.findBin(b).includes('/'));
test('an automatic run stops on the length of the file it got, and leaves no clip behind', { skip: !haveTools && 'yt-dlp/ffmpeg not installed' }, async () => {
  const fs = require('fs'); const path = require('path'); const os = require('os'); const http = require('http');
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwclip-'));
  const clip = path.join(dir, 'clip.mp4');
  execFileSync(video.findBin('ffmpeg'), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=30:size=160x120:rate=5', '-c:v', 'libx264', clip]);
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'video/mp4'); fs.createReadStream(clip).pipe(res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await video.grab(`http://127.0.0.1:${server.address().port}/clip.mp4`, { auto: true, maxSeconds: 10, seconds: 5, transcribe: false });
    assert.match(r.skipped || '', /minutes long/);
    assert.ok(Math.abs(r.seconds - 30) < 1, `seconds ${r.seconds}`);
    assert.strictEqual(r.video, null);
    assert.ok(!fs.existsSync(path.join(r.dir, 'download')));
    fs.rmSync(r.dir, { recursive: true, force: true });
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
