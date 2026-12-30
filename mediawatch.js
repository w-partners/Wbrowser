// mediawatch.js — a page with a video or a recording on it is watched and listened to by default.
//
// Asked for by the user 2026-12-31: opening a page should be enough; nobody should have to know
// that `wb video` exists. The work (download, frames, speech, sounds) takes from seconds to
// minutes, so it runs behind the reply: the page comes back at once and says the analysis has
// started; the first read after it is ready carries the result, and `wb video` waits for it.
//
// 🔵 WBROWSER_AUTOMEDIA=0 turns the automatic part off; `wb video` is unaffected.
const { grab } = require('./video');

const MAX_SECONDS = 600;   // longer than this is not started on its own; `wb video` still does it
const KEEP = 30;           // jobs remembered per engine

// Runs in the page. What here is worth playing — not background loops, not notification sounds.
// Read-only, and the same text on both lanes (playwright and raw CDP).
const DETECT = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width >= 200 && r.height >= 100; };
  const secs = (m) => (Number.isFinite(m.duration) ? m.duration : null);
  const src = (m) => { const s = m.currentSrc || m.src || ''; return /^https?:/.test(s) ? s : null; };
  const v = [...document.querySelectorAll('video')]
    .find((m) => vis(m) && !(m.loop && m.muted) && (secs(m) === null || secs(m) >= 3));
  const a = [...document.querySelectorAll('audio')]
    .find((m) => (m.currentSrc || m.src || m.querySelector('source')) && (m.controls || !m.paused || secs(m) >= 10));
  const meta = document.querySelector('meta[property="og:type"]');
  const og = ((meta && meta.content) || '').toLowerCase();
  const hit = v || a;
  return { url: location.href, og, element: v ? 'video' : a ? 'audio' : null, src: hit ? src(hit) : null };
})()`;

// Lists of many posts: whatever plays there is a preview, not what the page is about.
const FEED = /^\/(home|explore|search|results|feed|reels|foryou|notifications)?(\/(subscriptions|trending))?\/?$/i;

function worthIt(p) {
  if (!p || !/^https?:/.test(p.url || '')) return false;
  if (p.og === 'profile' || FEED.test(new URL(p.url).pathname)) return false;
  return !!p.element || /^(video|music)|^soundcloud:sound/.test(p.og || '');
}

const keyOf = (url) => String(url).split('#')[0];
const isPrivate = (url) => /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|\[)/.test(new URL(url).hostname + '.');
// The element's own address is chosen by the page. A public page must not point us at this
// machine or its network.
const safeSrc = (p) => (p.src && (!isPrivate(p.src) || new URL(p.src).host === new URL(p.url).host) ? p.src : null);

const jobs = new Map();
let line = Promise.resolve();   // one at a time in this engine

function start(p, run = grab) {
  const key = keyOf(p.url);
  const old = jobs.get(key);
  if (old) return old;
  const job = { url: key, state: 'running', shown: false, src: safeSrc(p) };
  job.promise = line.then(() => run(key, { auto: true, maxSeconds: MAX_SECONDS, src: job.src }))
    .then((video) => { job.state = video.skipped ? 'skipped' : 'done'; job.video = video; },
      (e) => { job.state = 'failed'; job.error = e.message; });
  line = job.promise;
  jobs.set(key, job);
  for (const [k, j] of jobs) { if (jobs.size <= KEEP) break; if (j.state !== 'running') jobs.delete(k); }
  return job;
}

// What the reply says about it. The result itself is given once, then only pointed at — a read
// repeated ten times must not carry ten transcripts.
function report(job) {
  const base = { state: job.state, url: job.url };
  if (job.state === 'failed') return { ...base, error: job.error };
  if (job.state === 'skipped') return { ...base, why: job.video.skipped };
  if (job.state === 'running' || job.shown) return base;
  job.shown = true;
  // It rides along on a page read: the start of a long transcript, the rest is in transcriptFile.
  const t = job.video.transcript;
  if (!t || !t.segments || t.segments.length <= 40) return { ...base, video: job.video };
  return { ...base, video: { ...job.video, transcript: { ...t, total: t.segments.length, segments: t.segments.slice(0, 40) } } };
}

// Called after a page was read, on either lane. Never fails the command it follows.
async function look(evaluate) {
  if (process.env.WBROWSER_AUTOMEDIA === '0') return undefined;
  let timer;
  try {
    const p = await Promise.race([evaluate(DETECT),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer in 5s')), 5000); })]);
    return worthIt(p) ? report(start(p)) : undefined;
  } catch (e) {
    return { state: 'failed', error: `could not check this page for video or audio: ${e.message.split('\n')[0]}` };
  } finally { clearTimeout(timer); }
}

// `wb video`: the automatic run's result when there is one, else a run of its own.
async function get(url, opts = {}, run = grab) {
  const job = jobs.get(keyOf(url));
  const plain = !opts.maxFrames && !opts.whisperModel && opts.transcribe !== false;
  if (job && plain) {
    await job.promise;
    if (job.state === 'done') { job.shown = true; return job.video; }
  }
  return run(url, { ...opts, src: job && job.src });
}

module.exports = { look, get, start, report, worthIt, safeSrc, DETECT };
