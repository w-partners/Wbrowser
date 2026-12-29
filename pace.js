// pace.js — the spacing, dwell, once-only and daily-limit rules for input, on every lane.
//
// 🔴 These used to exist only for cron jobs, and only when a job asked. A command typed by an
//    agent could open a page and post in the same second, post the same text twice after a
//    timeout, or post all day. They hold for every command now; there is no off switch.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const human = require('./human');
const { KINDS } = require('./sensitiveaction');

const GAP_MS = [800, 2500];           // between two input steps on one page
const DWELL_MS = [30000, 45000];      // between a page loading and something being sent from it
const REPEAT_MS = 10 * 60000;         // the same content again within this → refused
// 🔴 A post (a long text sent) on one site, then another within minutes, is the pattern sites act
//    on — the guideline asks 10 min+ between posts with a random spread. This held only for cron
//    jobs; an agent's own commands could post every 30s with different text. Now every lane.
// 🔵 ponytail: "a post" = a send carrying POST_CHARS+ of text; short replies and chat lines pass.
const POST_CHARS = 300;
// A post is published with a Post/Publish button; Send/Enter in a chat box is a message, not a post.
// 🔵 ponytail: Korean/Chinese labels must be the whole label (발행일 is a date, not a button). A post sent
//    with a key (Ctrl+Enter) is not seen as one — the probe cannot tell which key; add when a site does that.
const POST_LABEL = /\b(post|publish|tweet)\b|^\s*(게시|발행|등록|올리기|발행하기|게시하기|등록하기|글\s*등록|发布|发表|publicar)\s*$/i;
const POST_GAP_MS = [10 * 60000, 15 * 60000];
const MAX_PER_DAY = (() => {
  const raw = process.env.WBROWSER_DAILY_SUBMITS;
  if (raw === undefined || raw === '') return 100;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`WBROWSER_DAILY_SUBMITS="${raw}" must be a whole number of 1 or more`);
  return n;
})();

const lastInput = new Map();          // page key → when its last input step was let through
async function gap(key) {
  const now = Date.now();
  const at = lastInput.has(key) ? Math.max(now, lastInput.get(key) + human.rand(...GAP_MS)) : now;
  lastInput.delete(key);
  lastInput.set(key, at);
  // Reserved before sleeping, so two commands on one page queue up instead of both seeing "free".
  if (lastInput.size > 500) lastInput.delete(lastInput.keys().next().value);
  if (at > now) await human.sleep(at - now);
}
// The step is over: the next one is spaced from here, not from when this one began.
const done = (key) => lastInput.set(key, Math.max(Date.now(), lastInput.get(key) || 0));
// How long ago the last input on this page was — null if there was none. Sent with every look at the
// page: without it a caller cannot tell "the click did nothing" from "not on screen yet", and clicks again.
const since = (key) => (lastInput.has(key) ? Math.max(0, Date.now() - lastInput.get(key)) : null);

// Runs IN THE PAGE. `n` is the thing about to be pressed, or null for a key (the focused field).
// Says whether pressing it sends something, and what. Never looks at password fields.
function probe(n) {
  let key = !n;
  let a = n || document.activeElement;
  while (key && a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (!a || a === document.body) return null;
  // Enter or Space on a focused button presses that button.
  if (key && a.matches('button,[role=button],a[href],input[type=submit],input[type=button],input[type=image]')) key = false;
  const b = key ? a : (a.closest('button,a,[role=button],input[type=submit],input[type=image]') || a);
  const scope = b.closest('form') || b.closest('[role=dialog],dialog') || document;
  const long = 'textarea,[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only]';
  const text = (e) => ('value' in e ? e.value : e.innerText || '').trim();
  const shown = (e) => !!e.getClientRects().length;
  const fields = scope === document ? long
    : `${long},input:not([type=password]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]):not([type=checkbox]):not([type=radio]):not([type=file])`;
  const isLong = !key || a.matches('textarea') || a.isContentEditable;
  // Loose on the page, a button belongs to a composer only if the two sit close together — a Reply
  // button under another post is not what sends the draft at the top.
  let near = scope;
  if (!key && scope === document) {
    near = b;
    for (let i = 0; i < 8 && near.parentElement && near.parentElement !== document.body; i += 1) {
      near = near.parentElement;
      if ([...near.querySelectorAll(long)].some((e) => shown(e) && text(e))) break;
    }
  }
  const label = (b.innerText || b.value || b.getAttribute('aria-label') || '').trim().slice(0, 41);
  const bodies = [...near.querySelectorAll(long)].filter(shown).map(text).filter(Boolean);
  return {
    key,
    host: location.hostname,
    page: location.origin + location.pathname + location.search,
    age: performance.now(),
    label,
    // Which of the same-named buttons: two Buy buttons on one page are two things.
    nth: key ? 0 : [...document.querySelectorAll(b.tagName)].filter((e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 41) === label).indexOf(b),
    link: b.tagName === 'A',
    submit: !!(b.form && (b.type === 'submit' || b.type === 'image')),
    password: scope !== document && !!scope.querySelector('input[type=password]'),
    longField: isLong,
    body: key ? (isLong ? text(a) : (scope === document ? '' : bodies.join('\n'))) : bodies.join('\n'),
    content: [...near.querySelectorAll(fields)].filter(shown).map(text).filter(Boolean).join('\n'),
  };
}

// Space in a text field is a character; on a button it is a press.
const onKey = (p, space) => (space && p && p.key ? null : p);

const wordsOf = (kind) => KINDS.find((k) => k.kind === kind).words;
// A short label only: a whole card's text contains "share" without being a Share button.
const says = (label, kind) => {
  const t = label.toLowerCase();
  return t.length > 0 && t.length <= 40 && wordsOf(kind).some((w) => (/^[a-z ]+$/.test(w)
    ? new RegExp(`\\b${w}\\b`).test(t) : t.includes(w)));
};

// 'pay' | 'send' | null. A form with a password in it is a login (its own cooldown), not this.
// 🔵 ponytail: plain Enter in a one-line input is read as a search unless its form holds a written text.
function kindOf(p) {
  if (!p || p.password) return null;
  if (p.key) return p.body ? 'send' : null;
  if (/code|otp|코드|인증|验证码|código/i.test(p.label)) return null;       // "send me a code"
  if (says(p.label, 'pay') && !p.link) return 'pay';
  if ((says(p.label, 'send') || (POST_LABEL.test(p.label) && p.label.length <= 40)) && p.content) return 'send';
  return p.submit && p.body ? 'send' : null;
}

const fileFor = (cdpBase) => path.join(
  process.env.WBROWSER_SUBMITS_DIR || path.join(os.homedir(), '.wbrowser'),
  `submits-${new URL(cdpBase).port || '80'}.json`,
);
// 🔴 Missing → none yet. Unreadable → throw: reading it as none would lift the limit silently.
function load(f) {
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  try { const l = JSON.parse(raw); if (Array.isArray(l)) return l; } catch { /* said below */ }
  const err = new Error(`${f} is not valid — not sending anything until it is fixed or removed (it holds the daily limit)`);
  err.status = 500;
  throw err;
}
function save(f, list) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(list), { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
}
const dayOf = (t) => new Date(t).toLocaleDateString('sv');
const refuse = (status, msg) => { const e = new Error(msg); e.status = status; throw e; };

// Record one submission, or refuse it. Synchronous load→save: two commands cannot both pass.
// The content is kept only as a hash. Returns undo(), for a press that turned out to send nothing.
function reserve(cdpBase, p, kind, { explicit = false, now = Date.now(), max = MAX_PER_DAY, software: opts_software = false } = {}) {
  const f = fileFor(cdpBase);
  const list = load(f).filter((r) => now - r.at < 2 * 86400000);
  const hash = crypto.createHash('sha256').update(JSON.stringify([kind, p.page, p.content || p.body, kind === 'pay' ? [p.label, p.nth] : 0])).digest('hex');
  const post = kind === 'send' && !p.key && POST_LABEL.test(p.label || '') && String(p.content || p.body || '').length >= POST_CHARS;
  if (post && opts_software) {
    refuse(409, 'not pressed — this browser draws in software (headless / SwiftShader), and a post from it is '
      + 'an easy tell. Post from a normal (headed) browser with a real GPU.');
  }
  const prev = post && list.filter((r) => r.host === p.host && r.nextAt > now).sort((x, y) => x.nextAt - y.nextAt).pop();
  if (prev) {
    refuse(429, `not pressed — the last post on ${p.host} was ${Math.round((now - prev.at) / 60000)} min ago; `
      + `posts on one site are spaced 10–15 min apart. Send it after ${new Date(prev.nextAt).toLocaleTimeString('sv')}.`);
  }
  const same = list.find((r) => r.hash === hash && now - r.at < REPEAT_MS);
  if (same && !explicit) {
    refuse(409, `not pressed — the same content was already sent from this page ${Math.round((now - same.at) / 1000)}s ago. `
      + 'Look at the site first: it probably went through. To send it again on purpose, repeat the command with --idem <a new key>.');
  }
  const today = list.filter((r) => r.host === p.host && dayOf(r.at) === dayOf(now)).length;
  if (today >= max) {
    refuse(429, `not pressed — ${today} submissions on ${p.host} today from this browser, the daily limit (WBROWSER_DAILY_SUBMITS=${max}).`);
  }
  const rec = { id: crypto.randomUUID(), at: now, host: p.host, hash, ...(post ? { nextAt: now + human.rand(...POST_GAP_MS) } : {}) };
  save(f, [...list, rec]);
  return () => save(f, load(f).filter((r) => r.id !== rec.id));
}

// Called with what `probe` saw, before the press. Waits out the dwell, then reserves.
// Returns { kind, undo, waited } — kind null means it sends nothing and there is nothing to undo.
async function beforeSend(cdpBase, p, opts = {}) {
  const kind = kindOf(p);
  if (!kind) return { kind: null, undo: () => {}, waited: 0 };
  const undo = reserve(cdpBase, p, kind, opts);
  const waited = Math.max(0, Math.round(human.rand(...DWELL_MS) - p.age));
  if (waited) await human.sleep(waited);
  return { kind, undo, waited };
}

// 🔴 Going straight to a site's write page skips the way a person gets there (home → own blog →
//    the Write button) — the guideline's first rule for posting. Refused on goto; click Write.
// 🔵 ponytail: a list of known write pages; add a site here when an agent posts somewhere new.
const WRITE_PAGES = [
  [/(^|\.)blog\.naver\.com$/i, /postwrite|goblogwrite/i],
  [/(^|\.)cafe\.naver\.com$/i, /articlewrite|\/articles\/write/i],
  [/(^|\.)tistory\.com$/i, /\/manage\/(newpost|post)(\/|$)/i],
  [/(^|\.)brunch\.co\.kr$/i, /^\/write(\/|$)/i],
];
function directWrite(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!WRITE_PAGES.some(([h, pth]) => h.test(u.hostname) && pth.test(u.pathname))) return null;
  return `not opened — ${u.hostname}${u.pathname} is a write page, and going straight there is what a person never does. `
    + 'Open the site (or your blog) first and click its Write button.';
}

module.exports = { directWrite, POST_CHARS, POST_GAP_MS, gap, done, since, onKey, probe, kindOf, reserve, beforeSend, fileFor, GAP_MS, DWELL_MS, REPEAT_MS, MAX_PER_DAY };
