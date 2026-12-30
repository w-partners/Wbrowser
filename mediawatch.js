// mediawatch.js — a page with a video or a recording on it is watched and listened to by default.
//
// Asked for by the user 2026-12-31: opening a page should be enough; nobody should have to know
// that `wb video` exists. The work (download, frames, speech, sounds) takes from seconds to
// minutes, so it runs behind the reply: the page comes back at once and says the analysis has
// started; the first read after it is ready carries the result, and `wb video` waits for it.
//
// 🔵 WBROWSER_AUTOMEDIA=0 turns the automatic part off; `wb video` is unaffected.
const fs = require('fs');
const { grab, have, haveWhisper } = require('./video');

const MAX_SECONDS = 600;   // longer than this is not started on its own; `wb video` still does it
const KEEP = 30;           // jobs remembered per engine
const WAITING = 3;         // clips in line at once; scrolling a feed of clips must not queue hours of downloads
const RETRY_MS = 600000;   // a failed clip is tried again on a read after this long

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
  return { url: location.href, og, element: v ? 'video' : a ? 'audio' : null, src: hit ? src(hit) : null,
    seconds: hit ? secs(hit) : null };
})()`;

// Lists of many posts: whatever plays there is a preview, not what the page is about.
const FEED = /^\/(home|explore|search|results|feed|reels|foryou|notifications)?(\/(subscriptions|trending))?\/?$/i;

function worthIt(p) {
  if (!p || !/^https?:/.test(p.url || '')) return false;
  if (p.og === 'profile' || FEED.test(new URL(p.url).pathname)) return false;
  return !!p.element || /^(video|music)|^soundcloud:sound/.test(p.og || '');
}

const keyOf = (url) => String(url).split('#')[0];
// ponytail: names only — a public name that resolves to a private address passes; resolve first if that matters.
const isPrivate = (url) => { const h = new URL(url).hostname.replace(/\.$/, ''); return !h.includes('.') || /\.(local|internal|lan|localhost|home\.arpa)$/i.test(h) || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|\[)/.test(h + '.'); };
// The element's own address is chosen by the page. A public page must not point us at this
// machine or its network.
const safeSrc = (p) => (p.src && (!isPrivate(p.src) || new URL(p.src).host === new URL(p.url).host) ? p.src : null);

const jobs = new Map();
let line = Promise.resolve();   // one at a time in this engine

function start(p, run = grab) {
  const key = keyOf(p.url);
  const old = jobs.get(key);
  if (old && !(old.state === 'failed' && Date.now() - old.at > RETRY_MS)) return old;
  const queued = [...jobs.values()].filter((j) => j.state === 'running').length;
  if (queued >= WAITING) return { url: key, state: 'skipped', video: { skipped: `${queued} clips are already in line — not started on its own` } };
  const job = { url: key, state: 'running', shown: false, src: safeSrc(p) };
  // The player knows the length when the downloader does not (a plain <video src=…mp4>).
  const seconds = p.seconds > 0 ? p.seconds : undefined;
  job.promise = line.then(() => run(key, { auto: true, maxSeconds: MAX_SECONDS, src: job.src, seconds }))
    .then((video) => { job.state = video.skipped ? 'skipped' : 'done'; job.video = video; },
      (e) => { job.state = 'failed'; job.error = e.message; })
    .finally(() => { job.at = Date.now(); });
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
let toldNoTool = false;   // without yt-dlp nothing can start; said once, checked every time (installing it needs no restart)
async function look(evaluate) {
  if (process.env.WBROWSER_AUTOMEDIA === '0') return undefined;
  let timer;
  try {
    const p = await Promise.race([evaluate(DETECT),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer in 5s')), 5000); })]);
    if (!worthIt(p)) return undefined;
    // Said once, then quiet: a missing optional tool is not a failure on every page.
    if (!await have('yt-dlp')) { if (toldNoTool) return undefined; toldNoTool = true; return { state: 'off', url: keyOf(p.url), why: 'yt-dlp is not installed, so video and audio are not analysed (pipx install yt-dlp)' }; }
    return report(start(p));
  } catch (e) {
    // Not knowing whether a page has media (it was navigating, or busy) is not a failed analysis.
    console.warn(`[media] could not check a page for video or audio: ${e.message.split('\n')[0]}`);
    return undefined;
  } finally { clearTimeout(timer); }
}

// A result worth handing out again: its files are still there (swept after a day), nothing in it
// failed half-way (a missing ffmpeg, a crashed transcription), and a tool it lacked is still
// missing — installing it as the reply says must change the next answer.
async function reusable(v, tools = { have, haveWhisper }) {
  if (!v || v.note || (v.dir && !fs.existsSync(v.dir)) || !(v.frames || []).every((f) => fs.existsSync(f))) return false;
  if (v.transcriptError && !(/not installed/.test(v.transcriptError) && !await tools.haveWhisper())) return false;
  if (v.soundsError && !(/not installed/.test(v.soundsError) && !await tools.have('earshot'))) return false;
  return true;
}

// `wb video`: the automatic run's result when there is one, else a run of its own.
async function get(url, opts = {}, run = grab) {
  const job = jobs.get(keyOf(url));
  const plain = !opts.maxFrames && !opts.whisperModel && opts.transcribe !== false;
  if (job && plain) {
    await job.promise;
    // Frames are swept after a day; an engine that lives longer must not hand out missing files.
    const kept = job.state === 'done' && await reusable(job.video);
    if (kept) { job.shown = true; return job.video; }
  }
  const video = await run(url, { ...opts, src: job && job.src });
  // A plain run stands in for the automatic one: the next read does not download it again.
  if (plain && await reusable(video)) jobs.set(keyOf(url), { url: keyOf(url), state: 'done', shown: true, video, promise: Promise.resolve(), at: Date.now() });
  return video;
}

module.exports = { look, get, start, report, reusable, worthIt, safeSrc, DETECT };
