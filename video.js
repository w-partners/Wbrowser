// video.js — turn a page's video into something an agent can actually look at.
//
// 🔴 Why this exists: `wb read` can tell you a video is there, but a <video> on X, Reddit
//    or Instagram usually carries a blob: URL — built in the page's memory, not fetchable.
//    Measured 2026-09-27: an agent read an X post, reported the text faithfully, and never
//    mentioned the 41-second video sitting in it, because nothing in the tool could see it.
//    "The tool can't do this" was the wrong lesson; the tool just had no path.
//
// The path has two halves and this file owns the seam:
//   1. Find the real stream. yt-dlp already knows how to do this for X/YouTube/Reddit/etc,
//      so we hand it the PAGE url, not the blob. If yt-dlp does not know the site, we fall
//      back to stream URLs sniffed from the network (collected by the engine).
//   2. Turn it into frames. ffmpeg keyframes — an agent reads JPEGs, it cannot watch mp4.
//
// 🔵 Nothing here touches Chrome. It runs on URLs, so it works on the raw-CDP fallback and
//    never adds a utility world.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// 🔵 Resolve tools at call time, not at import. A missing yt-dlp must be a clear message
//    from the command the user ran, not a stack trace at engine start.
function findBin(name) {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', name),
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  for (const c of candidates) { if (fs.existsSync(c)) return c; }
  return name; // fall back to PATH
}

function run(bin, args, { timeout = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || '').split('\n').filter(Boolean).slice(-4).join(' | ');
        reject(new Error(msg || String(err)));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

// 🔴 Do NOT probe with `--version`. ffmpeg's flag is `-version` (one dash) and it exits
//    non-zero on `--version` while still printing the banner — so a probe that trusts the
//    exit code reports "ffmpeg is missing" on a machine where ffmpeg works fine. That is
//    exactly what happened here (2026-09-27): the video downloaded, then the tool told the
//    user to install a tool they already had. A wrong "not installed" sends someone off to
//    fix their machine instead of the code.
//    Existence on disk is the honest question, and it is also cheaper than spawning.
async function have(bin) {
  const resolved = findBin(bin);
  if (resolved.includes('/')) return fs.existsSync(resolved);
  // Not an absolute hit — ask PATH, still without depending on any exit-code convention.
  return (process.env.PATH || '').split(':').some((d) => d && fs.existsSync(path.join(d, bin)));
}

// 🔴 The count is the point. Ten frames of a 40-second clip is a summary; two is a guess.
//    Keep it bounded anyway — every frame is an image the agent has to read.
function frameCount(seconds, max) {
  if (!Number.isFinite(seconds) || seconds <= 0) return Math.min(8, max);
  if (seconds <= 15) return Math.min(8, max);
  if (seconds <= 60) return Math.min(14, max);
  if (seconds <= 300) return Math.min(24, max);
  return Math.min(max, 30);
}

// Pull metadata without downloading: tells us duration up front so the frame plan is honest.
async function probe(pageUrl) {
  const ytdlp = findBin('yt-dlp');
  const { stdout } = await run(ytdlp, [
    '--no-warnings', '--skip-download', '--no-playlist', '-I', '1',
    '--print', '%(title)s\t%(duration)s\t%(width)s\t%(height)s\t%(ext)s\t%(uploader)s\t%(is_live)s\t%(language)s',
    pageUrl,
  ], { timeout: 120000 });
  const line = stdout.trim().split('\n').filter(Boolean)[0] || '';
  const [title, duration, width, height, ext, uploader, live, lang] = line.split('\t');
  return {
    title: title || null,
    seconds: duration && duration !== 'NA' ? Number(duration) : null,
    width: width && width !== 'NA' ? Number(width) : null,
    height: height && height !== 'NA' ? Number(height) : null,
    ext: ext || null,
    uploader: uploader && uploader !== 'NA' ? uploader : null,
    ...(live === 'True' ? { live: true } : {}),
    ...(lang && lang !== 'NA' ? { lang } : {}),
  };
}

async function download(pageUrl, outDir) {
  const ytdlp = findBin('yt-dlp');
  fs.mkdirSync(outDir, { recursive: true });
  const tmpl = path.join(outDir, 'video.%(ext)s');
  await run(ytdlp, [
    '--no-warnings', '--no-playlist', '-I', '1', '--no-progress', '--max-filesize', '1G',
    // 🔵 Cap the height. A 4K download to make 14 thumbnails is pure waste, and on a slow
    //    link it turns a 20-second command into a timeout.
    '-f', 'bv*[height<=720]+ba/b[height<=720]/bv*+ba/b/ba',
    '--merge-output-format', 'mp4',
    '-o', tmpl, pageUrl,
  ], { timeout: 600000 });
  const files = fs.readdirSync(outDir).filter((f) => /^video\./.test(f));
  // prefer the merged mp4
  const pick = files.find((f) => f.endsWith('.mp4')) || files[0];
  if (!pick) throw new Error('yt-dlp finished but no media file was produced');
  return path.join(outDir, pick);
}

// How long is the file, really. yt-dlp's metadata can be absent or wrong for a re-encoded
// merge, and the even-sampling fallback needs a duration to divide by.
async function durationOf(videoPath) {
  try {
    const { stdout } = await run(findBin('ffprobe'), [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', videoPath,
    ], { timeout: 30000 });
    const d = Number(String(stdout).trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch { return null; }
}

async function extractFrames(videoPath, framesDir, wanted) {
  const ffmpeg = findBin('ffmpeg');
  fs.mkdirSync(framesDir, { recursive: true });
  // Keyframes only: fast, and they land on cuts rather than mid-motion blur.
  await run(ffmpeg, [
    '-loglevel', 'error', '-skip_frame', 'nokey', '-i', videoPath,
    '-vsync', '0', '-frame_pts', '1',
    '-vf', 'scale=512:-2',
    '-q:v', '4',
    path.join(framesDir, 'kf_%09d.jpg'),
  ], { timeout: 300000 });
  let frames = fs.readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).sort();
  // 🔴 A static screen recording can yield 2 keyframes for a 5-minute video. Falling back
  //    to even sampling is not a nicety — without it the agent "looked at the video" and
  //    saw the title card twice.
  if (frames.length < Math.min(4, wanted)) {
    for (const f of frames) fs.unlinkSync(path.join(framesDir, f));
    const secs = await durationOf(videoPath);
    // Spread `wanted` frames across the clip. Without a duration we cannot compute a rate,
    // so fall back to a slow fixed rate rather than guessing a wrong one.
    const fps = secs ? Math.max(wanted / secs, 0.05) : 0.5;
    await run(ffmpeg, [
      '-loglevel', 'error', '-i', videoPath,
      '-vf', `fps=${fps.toFixed(4)},scale=512:-2`,
      '-q:v', '4',
      path.join(framesDir, 'kf_%09d.jpg'),
    ], { timeout: 300000 }).catch(() => {});
    frames = fs.readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).sort();
  }
  // Trim evenly to the wanted count rather than dropping the tail — the end of a clip is
  // often where the payoff is.
  if (frames.length > wanted) {
    const keep = new Set();
    for (let i = 0; i < wanted; i += 1) {
      keep.add(frames[Math.round((i * (frames.length - 1)) / (wanted - 1 || 1))]);
    }
    for (const f of frames) { if (!keep.has(f)) fs.unlinkSync(path.join(framesDir, f)); }
    frames = [...keep].sort();
  }
  return frames.map((f) => path.join(framesDir, f));
}

// Transcribe locally with faster-whisper. No API key, no upload — the audio never leaves
// the machine.
// 🔴 "You need a Whisper API key" was wrong here (corrected 2026-09-28): faster-whisper was
//    already installed with its models cached, and transcribed a 19s clip in 1.3s on CPU.
//    Saying a capability is missing when it is installed is worse than not having it — the
//    user goes looking for a key instead of using what they have.
// 🔵 Optional by nature: if the package is absent we say so and still return the frames,
//    rather than failing the whole command over the audio.
const WHISPER_SNIPPET = `
import json, sys
from faster_whisper import WhisperModel
def load(name, **kw):
    return WhisperModel(name, device="cpu", compute_type="int8", **kw)
if len(sys.argv) > 2:
    m = load(sys.argv[2])
else:
    # small reads Korean and accents much better than base; use it when it is already here,
    # never download 460 MB nobody asked for.
    try:
        m = load("small", local_files_only=True)
    except Exception:
        m = load("base")
segs, info = m.transcribe(sys.argv[1], beam_size=1)
out = [{"start": round(s.start, 1), "end": round(s.end, 1), "text": s.text.strip()} for s in segs]
print(json.dumps({"language": info.language, "confidence": round(info.language_probability, 2),
                  "segments": out}, ensure_ascii=False))
`;

// 🔴 Speech and sound recognition each hold 0.5–1.4 GB and every core they get. Each agent has
//    its own engine, so "one at a time" must hold for the machine, not for the process: they
//    take turns on one file lock, at low priority. Without flock (macOS) only the per-engine
//    order holds.
function heavy(bin, args, opts) {
  const lock = path.join(os.homedir(), '.wbrowser', 'media.lock');
  const flock = findBin('flock');
  if (!flock.includes('/')) return run('nice', ['-n', '10', bin, ...args], opts);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const locked = [flock, '--no-fork', lock, 'nice', '-n', '10', bin, ...args];
  // Die with the engine. Measured 2026-12-31: after `wb down` a transcription kept three cores
  // busy for minutes, holding the lock, for a result nobody could receive any more.
  const setpriv = findBin('setpriv');
  if (setpriv.includes('/')) locked.unshift(setpriv, '--pdeathsig', 'TERM');
  // The timeout counts the wait for the lock too; with other engines in line, a job would be
  // killed before it started. ponytail: a flat hour of extra allowance, a queue if that proves short.
  return run(locked[0], locked.slice(1), { ...opts, timeout: opts.timeout + 3600000 });
}

// YouTube already has the words of most clips, in the language spoken. Seconds instead of
// minutes: a 9-minute clip was still transcribing after 3.5 minutes on a busy machine.
function readCaptions(json, lang) {
  const segments = (JSON.parse(json).events || [])
    .map((e) => ({
      start: Math.round((e.tStartMs || 0) / 100) / 10,
      end: Math.round(((e.tStartMs || 0) + (e.dDurationMs || 0)) / 100) / 10,
      text: (e.segs || []).map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim(),
    })).filter((s) => s.text);
  return segments.length ? { language: lang, source: 'captions', segments } : null;
}

async function captions(pageUrl, lang, outDir) {
  if (!lang || !/^[\w-]+$/.test(lang)) return null;
  try {
    await run(findBin('yt-dlp'), ['--no-warnings', '--no-playlist', '-I', '1', '--skip-download',
      '--write-subs', '--write-auto-subs', '--sub-langs', `${lang},${lang}-orig`, '--sub-format', 'json3',
      '-o', path.join(outDir, 'captions'), pageUrl], { timeout: 60000 });
  } catch { /* one language may have come before the error; without any we transcribe */ }
  const file = [`captions.${lang}.json3`, `captions.${lang}-orig.json3`]
    .map((f) => path.join(outDir, f)).find((f) => fs.existsSync(f));
  try { return file ? readCaptions(fs.readFileSync(file, 'utf8'), lang) : null; } catch { return null; }
}

async function transcribe(videoPath, { model } = {}) {
  const { stdout } = await heavy('python3', ['-c', WHISPER_SNIPPET, videoPath, ...(model ? [model] : [])],
    { timeout: 900000 });
  return JSON.parse(stdout.trim().split('\n').pop());
}

async function haveWhisper() {
  try {
    await run('python3', ['-c', 'import faster_whisper'], { timeout: 20000 });
    return true;
  } catch { return false; }
}

// What the sound is, besides words: music, applause, an engine, silence. `earshot` (optional,
// local) names it; loudness comes with it.
// 🔵 Listening costs 3–4 times the length of the sound on a busy machine (60s took over 200s,
//    2026-12-31). A longer clip is heard in three places instead: start, middle, end.
const PART = 7;
async function hear(file, seconds, outDir) {
  const sampled = seconds > PART * 3;
  let heard = file;
  if (sampled) {
    heard = path.join(outDir, 'heard.wav');
    const at = [0, (seconds - PART) / 2, seconds - PART].map((t) => `between(t,${t.toFixed(1)},${(t + PART).toFixed(1)})`);
    await run(findBin('ffmpeg'), ['-loglevel', 'error', '-y', '-i', file, '-vn',
      '-af', `aselect='${at.join('+')}',asetpts=N/SR/TB`, heard], { timeout: 300000 });
  }
  const { stdout } = await heavy(findBin('earshot'), ['describe', heard, '--json', '--top', '1'], { timeout: 900000 });
  const d = JSON.parse(stdout);
  const m = d.measurements || {};
  return {
    labels: (d.audioset || []).filter((x) => x.p >= 0.1).slice(0, 8).map((x) => ({ label: x.label, p: Math.round(x.p * 100) / 100 })),
    loudnessLufs: m.lufs ?? null, peakDb: m.peak_dbfs ?? null,
    ...(sampled ? { heardSeconds: PART * 3 } : {}),
  };
}

async function streamsOf(file) {
  const { stdout } = await run(findBin('ffprobe'), ['-v', 'error', '-show_entries',
    'stream=codec_type', '-of', 'csv=p=0', file], { timeout: 30000 });
  return new Set(stdout.split(/[\s,]+/));
}

// Automatic runs leave a folder each. Drop those older than a day (only our own prefix).
function sweep() {
  for (const d of fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('wbauto-'))) {
    const p = path.join(os.tmpdir(), d);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 86400000) fs.rmSync(p, { recursive: true, force: true }); } catch { /* another engine got it */ }
  }
}

function autoSkip(meta, max) {
  if (meta.live) return 'a live stream has no end to wait for';
  if (!(meta.seconds > 0)) return 'its length is not known — not started on its own';
  return meta.seconds > max ? `${Math.round(meta.seconds / 60)} minutes long — not started on its own` : null;
}

// The whole job: page URL in, frames, words and sounds out.
async function grab(pageUrl, opts = {}) {
  if (!await have('yt-dlp')) {
    throw new Error('yt-dlp is not installed — it is what knows how to get the real stream '
      + 'behind a blob: URL. Install it (pipx install yt-dlp) and run this again.');
  }
  let from = pageUrl;
  let meta;
  try { meta = await probe(pageUrl); } catch (e) {
    // The site is not one yt-dlp knows, but the page's own player had a plain address.
    if (!opts.src) throw e;
    from = opts.src;
    try { meta = await probe(from); } catch { throw e; }
  }
  // 🔴 An unknown length is not a short one: a radio stream or a feed has none, and would download
  //    until the 1 GB cap. Automatic runs start only on a length that is known and under the limit.
  if (!(meta.seconds > 0) && opts.seconds > 0) meta.seconds = opts.seconds;
  const skip = opts.auto && autoSkip(meta, opts.maxSeconds);
  if (skip) return { ...meta, skipped: skip };
  if (opts.auto) sweep();
  const outDir = opts.outDir || fs.mkdtempSync(path.join(os.tmpdir(), opts.auto ? 'wbauto-' : 'wbvideo-'));
  const maxFrames = Number(opts.maxFrames) > 0 ? Number(opts.maxFrames) : 30;
  const wanted = frameCount(meta.seconds, maxFrames);

  const result = { ...meta, dir: outDir, frames: [], video: null };
  if (opts.metaOnly) return result;
  if (!opts.auto) return analyse(result, from, meta, wanted, opts);
  // An automatic run keeps the frames, not the clip (up to 1 GB) — also when it stops half-way.
  try { return await analyse(result, from, meta, wanted, opts); } finally {
    fs.rmSync(path.join(outDir, 'download'), { recursive: true, force: true });
    result.video = null;
  }
}

async function analyse(result, from, meta, wanted, opts) {
  const outDir = result.dir;
  result.video = await download(from, path.join(outDir, 'download'));
  if (!await have('ffmpeg')) {
    result.note = 'Downloaded the video, but ffmpeg is missing so there are no frames to look '
      + 'at. Install ffmpeg to see inside the video.';
    return result;
  }
  const streams = await streamsOf(result.video);
  // The file is the truth: the player's length may have been an ad in front of the real clip.
  const real = await durationOf(result.video);
  if (real) {
    result.seconds = real;
    wanted = frameCount(real, Number(opts.maxFrames) > 0 ? Number(opts.maxFrames) : 30);
  }
  const late = opts.auto && autoSkip({ seconds: result.seconds }, opts.maxSeconds);
  if (late) { result.skipped = late; return result; }
  if (streams.has('video')) result.frames = await extractFrames(result.video, path.join(outDir, 'frames'), wanted);
  else result.audioOnly = true;

  // 🔵 Frames show what is on screen; the transcript is what was said. A talking-head clip
  //    is almost entirely the latter, and frames alone would report a face for 40 seconds.
  if (!streams.has('audio')) {
    result.transcript = { segments: [], note: 'no sound track in this clip' };
  } else if (opts.transcribe !== false) {
    const written = opts.whisperModel ? null : await captions(from, meta.lang, outDir);
    if (written) {
      result.transcript = written;
    } else if (await haveWhisper()) {
      try {
        const t = await transcribe(result.video, { model: opts.whisperModel });
        // 🔴 An empty transcript is a real answer ("this clip has no speech"), not a failure.
        //    Measured: the X clip is a silent animation and came back with one empty segment;
        //    reporting that as an error would send someone hunting a broken transcriber.
        const said = (t.segments || []).map((s) => s.text).join(' ').trim();
        result.transcript = said
          ? t
          : { language: t.language, segments: [], note: 'no speech detected in this clip' };
      } catch (e) {
        result.transcriptError = `local transcription failed: ${e.message}`;
      }
    } else {
      result.transcriptError = 'faster-whisper is not installed, so there is no transcript — '
        + 'frames only. Install it with: pip install faster-whisper (runs locally, no API key).';
    }
    if (await have('earshot')) {
      try { result.sounds = await hear(result.video, result.seconds, outDir); } catch (e) { result.soundsError = `sound analysis failed: ${e.message}`; }
    } else {
      result.soundsError = 'earshot is not installed, so sounds other than speech are not named. '
        + 'Install it with: uv tool install "earshot[listen] @ git+https://github.com/Leonxlnx/earshot"';
    }
  }
  const segs = (result.transcript && result.transcript.segments) || [];
  if (segs.length) {
    result.transcriptFile = path.join(outDir, 'transcript.txt');
    fs.writeFileSync(result.transcriptFile, segs.map((s) => `[${s.start}] ${s.text}`).join('\n'));
  }
  return result;
}

module.exports = { grab, have, autoSkip, readCaptions, probe, frameCount, findBin, transcribe, haveWhisper };
