// Human-shaped input — the one place that decides how a pointer moves and how keys are spaced.
//
// 🔴 Bot defences score the input stream, not the request: a pointer that
//    teleports to a button in 0ms, keys at a perfectly even interval, a click with no scroll or
//    movement before it — each is a tell. So by default every click travels a curved path with
//    easing and jitter, every key is held 45–110ms and spaced 35–145ms (log-normal), and a page gets a little scroll and
//    pointer movement after it loads.
// 🔵 Both the playwright path (engine.js) and the raw-CDP fallback (rawcdp.js) draw from here,
//    so the two never drift into different "humans".
// 🔴 Mandatory — there is no off switch (0.34.0). Every input path routes through here.

const rand = (a, b) => a + Math.random() * (b - a);

// Key timing follows the measured shape of a typing hand: how long a key is held (dwell,
// 45–110ms) and the gap from one key's release to the next press (flight, 35–145ms) are
// separate draws from a log-normal — most keys near the middle, a long tail of slow ones —
// never an even beat and never a flat uniform spread.
// 🔴 No speed-up for long text (it was cut to fit 30s before 0.41.0 — 5,000 characters went
//    in at ~6ms a key with no pauses, which is the exact tell). Long text takes as long as a
//    person takes; the client waits accordingly (wb / mcp-server scale their limit by size).
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const logNormal = (lo, hi) => {
  const mu = (Math.log(lo) + Math.log(hi)) / 2; const sd = (Math.log(hi) - Math.log(lo)) / 4;   // lo..hi ≈ ±2σ
  return Math.round(Math.min(hi, Math.max(lo, Math.exp(mu + sd * gauss()))));
};
const dwell = () => logNormal(45, 110);
const flight = () => logNormal(35, 145);
// Extra wait after a character: a stop after punctuation or a line break (250–750ms), a
// thinking pause between paragraphs — the second of two line breaks (1.5–4s).
const pauseAfter = (ch, prev = '') => {
  if (ch === '\n' && prev === '\n') return Math.round(rand(1500, 4000));
  if (/[.!?。…,，、;:\n]/.test(ch)) return Math.round(rand(250, 750));
  return 0;
};
// Now and then a person hits a neighbouring key and backspaces it. Returns the wrong key to
// type first, or null. Latin letters here; Hangul slips happen inside the composition (typeText).
const NEAR = { a: 'sq', b: 'vn', c: 'xv', d: 'sf', e: 'wr', f: 'dg', g: 'fh', h: 'gj', i: 'uo', j: 'hk', k: 'jl', l: 'k', m: 'n', n: 'bm', o: 'ip', p: 'o', q: 'w', r: 'et', s: 'ad', t: 'ry', u: 'yi', v: 'cb', w: 'qe', x: 'zc', y: 'tu', z: 'x' };
const TYPO_RATE = 0.02;
const typoFor = (ch) => {
  if (Math.random() >= TYPO_RATE) return null;
  const n = NEAR[ch.toLowerCase()];
  if (!n) return null;
  const w = n[Math.floor(Math.random() * n.length)];
  return ch === ch.toUpperCase() ? w.toUpperCase() : w;
};

// A Hangul syllable as an IME builds it: initial consonant, then consonant+vowel, then the
// full syllable if it has a final. null for anything that is not a precomposed syllable.
// ponytail: one step per jamo slot — a compound vowel (ㅘ) or double final (ㄺ) appears in one
// step, and a final that moves to the next syllable (한+ㅏ→하나) is not replayed.
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const hangulSteps = (ch) => {
  const c = ch.codePointAt(0) - 0xAC00;
  if (!(c >= 0 && c <= 11171)) return null;
  const lv = String.fromCharCode(0xAC00 + c - (c % 28));
  return c % 28 ? [CHO[Math.floor(c / 588)], lv, ch] : [CHO[Math.floor(c / 588)], lv];
};

// Type a string through a lane's primitives — the ONE place the rhythm is decided, so the
// playwright lane and the raw-CDP lane never drift into different "humans".
//   io.key(ch, holdMs)     press-hold-release one character ('Backspace' for a correction)
//   io.compose(text, holdMs) set the IME composition (omit when the field takes no IME)
//   io.commit(text)        commit the composition
// typos:false in password / number / maxlength fields (a slip there can be refused, and the
// Backspace then eats a right character).
async function typeText(str, io, { typos = true } = {}) {
  let prev = '';
  // A line break is one Enter, whatever the text's line endings (CRLF would press it twice).
  for (const ch of String(str).replace(/\r\n?/g, '\n')) {
    const steps = io.compose ? hangulSteps(ch) : null;
    if (steps) {
      for (let i = 0; i < steps.length; i += 1) {
        await io.compose(steps[i], dwell());
        // A wrong final, seen and backspaced back to the open syllable.
        if (typos && i === 1 && Math.random() < TYPO_RATE) {
          const base = steps[1].charCodeAt(0); const t = 1 + Math.floor(Math.random() * 27);
          const wrong = String.fromCharCode(base + t);
          if (wrong !== ch) {
            await sleep(flight()); await io.compose(wrong, dwell());
            await sleep(rand(120, 350)); await io.compose(steps[1], dwell());
          }
        }
        await sleep(flight());
      }
      await io.commit(ch);
    } else {
      const slip = typos ? typoFor(ch) : null;
      if (slip) {
        await io.key(slip, dwell()); await sleep(rand(120, 350));
        await io.key('Backspace', dwell()); await sleep(flight());
      }
      await io.key(ch, dwell());
    }
    await sleep(flight() + pauseAfter(ch, prev));
    prev = ch;
  }
}
// How long a client should wait for a command carrying `n` characters of text: typing runs
// ~0.15s a latin key, ~0.45s a Hangul syllable (3 composition steps, measured), plus pauses;
// 1s a character is a ceiling, not an estimate.
const hasHangul = (t) => /[\uAC00-\uD7A3]/.test(String(t));
const typeBudgetMs = (n) => Math.ceil(n * 1000);

// A point inside the middle half of a box — people do not hit the exact centre, but they do
// not hit the edge either (edges can belong to a neighbouring element).
function pointIn(box) {
  return { x: box.x + box.width * rand(0.3, 0.7), y: box.y + box.height * rand(0.3, 0.7) };
}

// Cubic Bezier from→to with two control points pushed off the straight line, sampled with
// ease-in-out so the pointer accelerates then settles. Returns [{x, y, wait}], last = `to`.
function mousePath(from, to) {
  const dx = to.x - from.x; const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const steps = Math.max(8, Math.min(40, Math.round(dist / 18)));
  // Perpendicular offset for the bend, proportional to the distance (capped).
  const bend = Math.min(dist * 0.3, 120);
  const nx = dist ? -dy / dist : 0; const ny = dist ? dx / dist : 0;
  const c1 = { x: from.x + dx * rand(0.2, 0.4) + nx * rand(-bend, bend), y: from.y + dy * rand(0.2, 0.4) + ny * rand(-bend, bend) };
  const c2 = { x: from.x + dx * rand(0.6, 0.8) + nx * rand(-bend, bend), y: from.y + dy * rand(0.6, 0.8) + ny * rand(-bend, bend) };
  const pts = [];
  for (let i = 1; i <= steps; i += 1) {
    const s = i / steps;
    const t = s < 0.5 ? 2 * s * s : 1 - ((-2 * s + 2) ** 2) / 2;   // ease-in-out
    const u = 1 - t;
    const x = u ** 3 * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * to.x;
    const y = u ** 3 * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * to.y;
    const last = i === steps;
    pts.push({ x: last ? to.x : x + rand(-0.6, 0.6), y: last ? to.y : y + rand(-0.6, 0.6), wait: Math.round(rand(6, 18)) });
  }
  return pts;
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Last known pointer position per page — a path starts where the pointer actually is.
const where = new WeakMap();
function startOf(key, viewport) {
  return where.get(key) || { x: rand(0.2, 0.8) * (viewport.width || 1200), y: rand(0.2, 0.8) * (viewport.height || 800) };
}

// Move along a path, then press and release with a human hold time.
// `move(x, y)` / `down(x, y)` / `up(x, y)` are the transport (playwright mouse or raw CDP).
async function clickAlong(key, viewport, target, { move, down, up }) {
  for (const p of mousePath(startOf(key, viewport), target)) { await move(p.x, p.y); await sleep(p.wait); }
  where.set(key, target);
  await sleep(rand(60, 180));          // aim, then press
  await down(target.x, target.y);
  await sleep(rand(50, 130));          // hold
  await up(target.x, target.y);
}

// After a page loads: drift the pointer a little, scroll down, then back to where it was —
// so a screenshot or read that follows still sees the top of the page.
async function warmUp(key, viewport, { move, wheel }) {
  const to = { x: rand(0.3, 0.7) * (viewport.width || 1200), y: rand(0.3, 0.6) * (viewport.height || 800) };
  for (const p of mousePath(startOf(key, viewport), to)) { await move(p.x, p.y); await sleep(p.wait); }
  where.set(key, to);
  const down = Math.round(rand(200, 500));
  for (let i = 0; i < 3; i += 1) { await wheel(down / 3); await sleep(rand(80, 200)); }
  await sleep(rand(200, 500));
  await wheel(-down);
  await sleep(rand(100, 300));
}

module.exports = { dwell, flight, logNormal, pauseAfter, typoFor, hangulSteps, hasHangul, typeText, typeBudgetMs, pointIn, mousePath, clickAlong, warmUp, sleep, rand };
