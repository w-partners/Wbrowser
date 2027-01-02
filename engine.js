// engine.js — a control engine that attaches over CDP to an already-running Chrome and drives it.
//
//   POST /act       { tab?, account?, agent?, goto?, click?, type?, press?,
//                     wait?, read?, shot?, eval?, console?, errors?, network? }
//   GET  /health    engine / browser status
//   GET  /tabs      open tabs
//   GET  /windows   windows per profile (account)
//   GET  /logins    cookie counts per domain (values are never returned)
//   GET  /session   export cookies   POST /session  restore cookies
//
// 🔴 This does not launch the browser — launch.js must already be running.
// 🔴 Bind to 127.0.0.1 only. This engine drives the browser the user is logged
//    into, so exposing it externally hands over every one of those sessions.
// 🔴 Cookie 'values' are never returned anywhere except /session.

const http = require('http');

// 🔴 Without playwright you only get a stack trace and never the words
//    "run npm install" (measured). preflight.js holds the single test and the single
//    message — see the note there for why this is not inlined.
require('./preflight').requireInstalled();

// 🔵 Patchright: playwright's API without the CDP `Runtime.enable` it normally holds open on every
//    page. That one call is visible to the page (it serializes console arguments), and measured
//    2026-11-30 it was what a detector flagged on ours while Aside passed the same test.
//    🔴 Two differences to know: `evaluate` runs in an isolated world unless its fourth argument
//    is `false`, and page 'console' events never fire (see readConsole).
const { chromium } = require('patchright-core');
const { appendJournal } = require('./journal');
const vault = require('./vault');
const loginfields = require('./loginfields');
const credaudit = require('./credaudit');
const sitememory = require('./sitememory');
const human = require('./human');
const identity = require('./identity');
const workerua = require('./workerua');
const challenge = require('./challenge');
const idem = require('./idem');
const mediawatch = require('./mediawatch');
const owners = require('./owners');
const tablife = require('./tablife');
const ownbrowser = require('./ownbrowser');

// Transport for human.js on the playwright path. connectOverCDP pages have no fixed viewport
// (viewportSize() is null), so ask the page.
const pageMouse = (page) => ({
  move: (x, y) => page.mouse.move(x, y),
  down: () => page.mouse.down(),
  up: () => page.mouse.up(),
  wheel: (dy) => page.mouse.wheel(0, dy),
});
const viewportOf = (page) => page.evaluate(() => ({ width: innerWidth, height: innerHeight }));

// 🔴 Every click and every keystroke the engine makes goes through these two — commands,
//    login autofill, "Sign in with Google" alike. Human-shaped input is not optional
//    (0.34.0): there is no switch that turns it off, so no path can quietly bypass it.
// 🔴 Input goes only to a tab a person could see. A background tab gets its timers throttled
//    and a minimized window can drop input, so: if hidden, bring the tab forward once; still
//    hidden (window minimized) → refuse rather than type into nowhere.
async function ensureVisible(page) {
  const vis = () => page.evaluate(() => document.visibilityState).catch(() => 'unknown');
  if (await vis() !== 'hidden') return;
  await page.bringToFront();
  await human.sleep(human.rand(150, 350));
  if (await vis() === 'hidden') {
    const err = new Error('the tab is not visible (is the window minimized?) — input to a hidden tab can be throttled or lost. Restore the window and run the command again.');
    err.status = 409;
    throw err;
  }
}

// 🔴 Bring an off-screen element into view the way a hand does — with the wheel — instead of
//    a programmatic jump. Returns true once it is in view, false if the wheel cannot move it
//    (a nested scroller elsewhere, a fixed element); the caller then scrolls programmatically
//    and says so.
async function wheelIntoView(page, el) {
  const vp = await viewportOf(page);
  for (let i = 0; i < 30; i += 1) {
    const b = await el.boundingBox();
    if (!b) return false;
    const h = Math.min(b.height, vp.height * 0.6);
    if (b.y >= 0 && b.y + h <= vp.height) return true;
    const want = (b.y + h / 2) - vp.height * human.rand(0.35, 0.6);
    const dy = Math.sign(want) * Math.min(Math.abs(want), human.rand(220, 420));
    await page.mouse.wheel(0, dy);
    await human.sleep(human.rand(70, 180));
    const a = await el.boundingBox();
    if (!a || Math.abs(a.y - b.y) < 1) return false;
  }
  return false;
}
async function bringIntoView(page, el) {
  if (await wheelIntoView(page, el)) return null;
  await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  return 'scrolled into view without the wheel (the wheel did not move it)';
}

// `onInput` runs right before the first event that can change the page — the trial and the
// scroll before it can fail without anything pressed (idem: see `acted`).
async function humanClick(page, el, timeout = 10000, onInput) {
  await ensureVisible(page);
  const scrolled = await bringIntoView(page, el);
  // Let playwright do its actionability checks (visible, stable, not covered) without
  // clicking, then travel there along a curve and press like a hand would (human.js).
  await el.click({ trial: true, timeout });
  const box = await el.boundingBox();
  if (!box || box.width < 1 || box.height < 1) {
    throw new Error('the element has no box to aim at (zero-size or not rendered) — a hand cannot click it either');
  }
  // 🔴 trial checked the CENTRE; a random point elsewhere can fall in the gap of a wrapped
  //    link or under a badge covering part of the box. Only aim at a point the element
  //    itself (or its child) would receive; if none of a few picks qualifies, use the
  //    centre trial already vetted.
  let aim = null;
  for (let i = 0; i < 5 && !aim; i += 1) {
    const p = human.pointIn(box);
    const hits = await el.evaluate((n, q) => {
      const h = document.elementFromPoint(q.x, q.y); return !!h && (h === n || n.contains(h));
    }, p).catch(() => false);
    if (hits) aim = p;
  }
  if (!aim) aim = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  if (onInput) onInput();
  await human.clickAlong(page, await viewportOf(page), aim, pageMouse(page));
  return scrolled;
}

// 🔴 Compare what the field holds with what was meant — Hangul composed through an IME can
//    arrive split (ㅎㅏㄴ) or short a syllable, and the command used to report success either
//    way. NFC on both sides, otherwise exact — a dropped space or hyphen is a different text.
//    An input mask that adds its own (010-1234) shows the same both ways and is said, not failed.
//    A rich editor renders its own whitespace (nbsp, line breaks): there spacing is collapsed
//    and the text only has to be in it.
// null = could not read it (the field is gone, the page moved on) — never the same as empty.
const fieldText = (field) => field.evaluate((n) => (('value' in n) ? n.value : n.innerText || ''), null, { timeout: 3000 }).catch(() => null);
const unreadable = () => {
  const err = new Error('type: the field could not be read back after typing (it is gone or the page changed) — not retyped, and nothing after it in this command ran.');
  err.status = 422;
  return err;
};
const nfc = (t) => String(t || '').normalize('NFC').replace(/\r\n?/g, '\n');
const spaced = (t) => nfc(t).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const holds = (got, want, rich) => (rich ? spaced(got).includes(spaced(want)) : nfc(got) === nfc(want));

// Focus, clear with keys (select-all + Backspace, as a person would), then type with human
// rhythm (human.typeText). Returns notes about what the field did with the text.
async function humanType(page, field, text, onInput) {
  await ensureVisible(page);
  // 🔴 Bring it into view and focus it — do not click. A field below the fold is
  //    perfectly typeable but not clickable, and click() then times out on something
  //    that was never broken. Measured 2026-08-25: an input at y=972 in an 805px
  //    viewport failed this way.
  const notes = [];
  const scrolled = await bringIntoView(page, field);
  if (scrolled) notes.push(scrolled);
  await field.focus({ timeout: 10000 });
  // 🔵 Typos only where free text goes: a slip in a number/email/tel/url field can be refused
  //    by the field, and the Backspace then eats a character that was right.
  const kind = await field.evaluate((n) => ({
    rich: !('value' in n),
    plain: !('value' in n) || n.tagName === 'TEXTAREA' || ['text', 'search', ''].includes((n.getAttribute('type') || '').toLowerCase()),
    maxLength: n.maxLength > 0 ? n.maxLength : 0,
  })).catch(() => ({ rich: false, plain: false, maxLength: 0 }));
  kind.secret = await field.evaluate(`(${secretfield.isSecret})`).catch(() => true);
  const clear = async () => {
    const has = await field.evaluate((n) => (('value' in n) ? n.value : n.textContent || '').length > 0).catch(() => true);
    if (!has) return;
    await page.keyboard.press('ControlOrMeta+A', { delay: human.dwell() });
    await human.sleep(human.flight());
    await page.keyboard.press('Backspace', { delay: human.dwell() });
    await human.sleep(human.flight());
  };
  if (onInput) onInput();                          // clearing with keys already changes the field
  await clear();
  const str = String(text == null ? '' : text);
  // 🔴 Hangul goes through the IME the way a Korean keyboard does it — composition start →
  //    update (ㅎ → 하 → 한) → commit — not as a pasted character. Not in a password field
  //    (browsers turn the IME off there).
  // 🔴 No silent fallback: if the IME session cannot be opened, the reply says so.
  let cdp = null;
  if (!kind.secret && human.hasHangul(str)) {
    cdp = await page.context().newCDPSession(page).catch((e) => { notes.push(`Hangul typed without IME composition (${e.message})`); return null; });
  }
  const PRINTABLE = /^[\x20-\x7e]$/;
  const NAMED = { '\n': 'Enter', '\t': 'Tab', Backspace: 'Backspace' };
  try {
    await human.typeText(str, {
      key: async (ch, hold) => {
        const k = NAMED[ch] || ch;
        if (!NAMED[ch] && !PRINTABLE.test(k)) { await page.keyboard.insertText(ch); return; }
        await page.keyboard.down(k); await human.sleep(hold); await page.keyboard.up(k);
      },
      compose: cdp && (async (t, hold) => {
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: '', windowsVirtualKeyCode: 229 });
        await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
        await human.sleep(hold);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Process', code: '', windowsVirtualKeyCode: 229 });
      }),
      commit: (t) => cdp.send('Input.insertText', { text: t }),
    // Typos only where free text goes: a slip in a number/email/tel/url field can be refused
    // by the field, and the Backspace then eats a character that was right. Never in a
    // password field; not in a maxlength field either (a full field refuses the slip).
    }, { typos: !kind.secret && kind.plain && !kind.maxLength });
  } finally { if (cdp) await cdp.detach().catch(() => {}); }
  // 🔴 Check it landed. One retry with text inserted straight into the field (no key events,
  //    so no IME in the way), character by character at the same spacing; still wrong → fail,
  //    so a press Enter later in the same command cannot submit the wrong text.
  const first = await fieldText(field);
  // 🔴 Unreadable is not "wrong": retyping would put the text into whatever has focus now.
  if (first === null) throw unreadable();
  // A maxlength field keeps only the first N characters — that is the field, not a failure.
  if (kind.maxLength && !holds(first, str, kind.rich) && [...str].length > kind.maxLength
      && holds(first, [...str].slice(0, kind.maxLength).join(''), kind.rich)) {
    notes.push(`the field keeps at most ${kind.maxLength} characters — the rest was not taken`);
  } else if (!holds(first, str, kind.rich)) {
    await clear();
    for (const ch of str) {
      await page.keyboard.insertText(ch);
      await human.sleep(human.flight());
    }
    const got = await fieldText(field);
    if (got === null) throw unreadable();
    // 🔵 Same result both ways (keys, then no keys) → the page reformats what it is given
    //    (upper-casing, a +82 or ₩ prefix). Said in the reply, not failed.
    if (!holds(got, str, kind.rich) && nfc(got) === nfc(first)) {
      // No lengths in a secret field — they would say how long the password is.
      notes.push(kind.secret ? 'the page reformatted the text — same result typed with and without keys'
        : `the page reformatted the text (the field shows ${[...nfc(got)].length} characters for ${[...nfc(str)].length} typed) — same result typed with and without keys`);
      return notes.join('; ');
    }
    if (!holds(got, str, kind.rich)) {
      // 🔵 No lengths here: on an automatic login this text is the stored password.
      const err = new Error('type: the field does not hold what was typed, even after retyping without the IME. Nothing after it in this command ran.');
      err.status = 422;
      throw err;
    }
    notes.push('typed text did not match the first time (IME?) — retyped without key events and checked');
  }
  return notes.length ? notes.join('; ') : null;
}
const os = require('os');
const path = require('path');

const PORT = process.env.WBROWSER_PORT || 7981;

// --- credential state (see docs/DESIGN-credential-vault.md) ---
// 🔴 The master passphrase is entered once per engine start; we hold only the passphrase in
//    memory (not the decrypted payload) and decrypt per-use, then drop the plaintext. The AI
//    driving wb never receives any of this — these live only in the engine process.
const CRED_VAULT_FILE = process.env.WBROWSER_CRED_FILE
  || path.join(os.homedir(), '.wbrowser', 'creds.enc');
const CRED_AUDIT_FILE = process.env.WBROWSER_CRED_AUDIT
  || path.join(os.homedir(), '.wbrowser', 'creds-audit.log');
let credPassphrase = null;          // set by /cred/unlock, held for the engine's lifetime
const credSubmitPolicy = new Map(); // origin -> 'always' | 'never' (remembered after first use)

// --- local site memory (which site an agent used for which task; local-only, never to an LLM)
const SITE_MEMORY_FILE = process.env.WBROWSER_MEMORY_FILE
  || path.join(os.homedir(), '.wbrowser', 'memory.json');
// 🔵 Which browser this engine drives, for the tab label. 1 is the Chrome you were
//    already in; 2, 3… are the named ones. A tab then reads `[1-2]` — browser 1,
//    tab 2 — which is how a person refers to it out loud.
const BROWSER_NUM = process.env.WBROWSER_BROWSER_NUM || '1';
// 🔵 A tab's permanent id, monotonic and never reused. A person points at a tab as
//    [browser-id] — [1-3] is always the same tab, even after tab 2 is closed and
//    others open. Order-based numbering could not do that (close one and the rest
//    renumber), which is why "[1-3], look at that one" was ambiguous. The counter is
//    seeded from tabs already open so ids stay unique across an engine restart.
let tabSeq = 0;
function nextTabId() { tabSeq += 1; return tabSeq; }
// 🔵 CDP address. Accepts both WBROWSER_CDP (full URL) and WBROWSER_CDP_PORT (port only).
//    launch.js uses _PORT, and if the engine ignores it then whenever the user changes
//    the port the engine silently attaches to the default 9222 (= someone else's
//    browser). This actually went wrong that way.
// 🔵 Tab snapshot state. The directory rule lives in launch.js (one definition, both
//    processes) — requiring it here is safe because launch.js guards its own main block.
let lastTabSnapshot = 0;
const CDP_PORT_FOR_SNAPSHOT = process.env.WBROWSER_CDP_PORT || 9222;
function stateDirFor() { return require('./launch').stateDir(); }
const CDP = process.env.WBROWSER_CDP
  || `http://127.0.0.1:${process.env.WBROWSER_CDP_PORT || 9222}`;

// 🔴 connectOverCDP's own `timeout` only covers opening the websocket. Once connected,
//    playwright replays one `executionContextCreated` per stale utility world before it
//    returns — and THAT phase is not bounded by the option. With enough worlds it never
//    returns, and because the engine calls connect() from inside /health, /health then
//    never answers: the port is held, the process is alive, and every probe times out with
//    no cause given (reported 2026-09-05, idifference: `wb up` hung >3min after a reconnect,
//    the log's last line was the reconnect attempt, then silence). A hang that says nothing
//    is worse than a failure that does. So bound the WHOLE call with a wall-clock race that
//    fires even when the built-in timeout does not, and turn the hang into a named error.
//    Tunable, defaulting to the 30s line we tell people to use as "hung, not slow".
const CONNECT_TIMEOUT = Number(process.env.WBROWSER_CONNECT_TIMEOUT || 30000);
// 🔴 One attach at a time, shared. Requests that find no browser each called connect(), each
//    attached, and only the last assignment to `browser` survived — the others stayed open,
//    unclosed, each attached to every tab. Measured 2026-12-30 (a host at load 58): one engine held
//    27 connections to Chrome after 299 reconnect lines, where a quiet engine holds 2-3.
//    Callers that arrive while an attach is running now get that same browser.
// 🔴 Given, not left to playwright. Without it, connectOverCDP opens the websocket and THEN awaits
//    mkdtemp outside its own cleanup, so a timeout landing there leaves the socket open, never
//    used and never closed. On a host at load ~400 every connect ran into its timeout: one engine
//    held 5,887 such sockets (each 366 bytes out, 239 in — the handshake and nothing else), growing
//    ~5 a minute (2027-01-02). With the folder given there is no await between open and cleanup.
//    One folder per attach, removed when that connection ends — as playwright did (downloads land there).
function newArtifactsDir() { return require('fs').mkdtempSync(path.join(os.tmpdir(), 'wbrowser-artifacts-')); }
function dropArtifactsDir(dir) { try { require('fs').rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
let attaching = null;
function connectOverCDPBounded() {
  if (!attaching) attaching = connectOnce().finally(() => { attaching = null; });
  return attaching;
}
async function connectOnce() {
  let timer;
  const hardStop = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(
      `connectOverCDP did not return within ${CONNECT_TIMEOUT}ms — its own timeout does not `
      + `cover replaying stale execution contexts, so a large buildup hangs it here. This is `
      + `the "hung, not slow" case: only a Chrome restart clears the buildup (the worlds live `
      + `in Chrome's memory), and it may be the master's window, so get the master's OK first.`)),
      CONNECT_TIMEOUT);
  });
  try {
    // Keep playwright's own (shorter) timeout too — a clean "websocket won't open" still
    // fails fast with its own message; the race only backstops the unbounded replay phase.
    // 🔴 Do NOT hardcode this. It was 10000, while the outer race honoured
    //    WBROWSER_CONNECT_TIMEOUT — so on a loaded machine the inner timeout always fired
    //    first and raising the documented knob changed nothing. Measured 2026-10-01 at
    //    load 41: Chrome answered raw CDP in 16ms while connectOverCDP kept timing out at
    //    10s, the engine dropped to the fallback, recovered, and dropped again. The symptom
    //    read as "the browser is broken" when the browser was idle and the machine was busy.
    //    🔵 Keep it below the outer race so a clean "websocket won't open" still fails fast
    //    with playwright's own message; the race only backstops the unbounded replay phase.
    const inner = Math.max(5000, Math.floor(CONNECT_TIMEOUT * 0.8));
    const dir = newArtifactsDir();
    const attempt = chromium.connectOverCDP(CDP, { timeout: inner, artifactsDir: dir });
    attempt.then((b) => b.on('disconnected', () => dropArtifactsDir(dir)), () => dropArtifactsDir(dir));
    try {
      return await Promise.race([attempt, hardStop]);
    } catch (e) {
      // 🔵 Losing the race does not stop the attempt. Its own timeout (inner) normally ends it
      //    first, but with a blocked event loop or WBROWSER_CONNECT_TIMEOUT under 5000 it can
      //    still land later, held by nobody. Close whatever it turns into (a disconnect only:
      //    no tab is closed and Chrome keeps running).
      attempt.then((late) => late.close().catch(() => {}), () => {});
      throw e;
    }
  } finally {
    clearTimeout(timer);
  }
}

let browser = null;
let ctx = null;
const tabs = new Map();          // name -> page

// 🔴 Remember, across requests, that the one-shot reconnect already failed. The flag that
//    guards the reconnect cannot be a function argument: each request calls connect()
//    fresh, so an argument resets every time and the "once" becomes once-per-request.
//    Measured 2026-09-04 (zalman): [reconnect] logged 68 times in one sitting because of
//    exactly that. This engine-lifetime flag makes the reconnect truly one-shot — after it
//    fails, every later request goes straight to the restart-Chrome message until a
//    successful connect clears it.
// 🔴 Start degraded on purpose when playwright cannot pair with the installed Chrome.
//    Measured 2026-10-01: playwright 1.63.0 (the latest; it bundles Chrome 153) against
//    Chrome 154 — connectOverCDP timed out at 120s while raw CDP opened a tab and rendered
//    x.com in 6s. There is no newer playwright to upgrade to, so every request paid ~24s to
//    fail before falling back, and the first one in a session always surfaced as an error.
//    WBROWSER_FORCE_RAWCDP=1 skips that toll: go straight to the lane that works.
// 🔵 It is opt-in because the raw lane is narrower (click is coordinate-based). When
//    playwright and Chrome pair again, unset it — nothing else changes.
const RAWCDP_PINNED = process.env.WBROWSER_FORCE_RAWCDP === '1';
let reconnectFailed = RAWCDP_PINNED;
// 🔴 Clearing the degraded flag must go through here. It was cleared in three places, and
//    one of them (a successful connect during startup) silently un-pinned an engine the
//    operator had deliberately pinned to raw CDP — the pin looked set and the next request
//    still went down the playwright path that does not work here. Measured 2026-10-01:
//    FORCE_RAWCDP=1 was in the process environment while a collect ran `via: "pw"` and
//    timed out at 318s. A pin that can be revoked by the thing it is pinning against is
//    not a pin.
function clearDegraded() { if (!RAWCDP_PINNED) reconnectFailed = false; }
// 🔴 Also guard against CONCURRENT reconnects. Requests arrive back-to-back, and the
//    failure flag is only set AFTER the reconnect returns — so several requests can pass
//    the gate and each start their own reconnect before any of them fails. Measured
//    2026-09-04 (zalman): [reconnect] fired 6 times where it should have been 1, from
//    exactly this race. Setting a "reconnect in progress" flag at the START closes it: the
//    requests that pile in during the attempt see it and go straight to the wait/message
//    instead of launching their own.
let reconnecting = false;

// 🔵 SSOT for "is Chrome answering raw CDP right now". A half-dead browser websocket (the
//    socket playwright holds went one-way — proxy recycle / idle timeout, common across a
//    network boundary like Windows Chrome ↔ WSL2) leaves Chrome itself perfectly healthy:
//    HTTP /json/version answers instantly while every playwright round trip hangs. Both the
//    connect() timeout path and the getTab knock path ask this same question, so it lives in
//    one place. Short, bounded — a hang here would defeat the purpose.
async function rawCdpAlive() {
  try {
    const r = await fetch(`${CDP}/json/version`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

// 🔴 Is THIS PAGE's renderer answering, as opposed to Chrome as a whole? These are different
//    questions and conflating them sent people to restart things that were fine.
//    Measured 2026-10-03: x.com had been open for hours; its websocket connected in 27ms but
//    `Runtime.evaluate 1` never returned, while every other tab and /json/version answered
//    instantly. Chrome was healthy, the browser socket was healthy, and only that one renderer
//    was gone — so "half-dead socket" was the wrong diagnosis, and reconnecting, restarting the
//    engine and restarting Chrome would all have left the dead tab exactly where it was. The
//    only fix is closing that tab.
// 🔵 Cheap and bounded: a fresh websocket to that target plus a trivial evaluate. A live
//    renderer answers in a few ms, so 2.5s is generous; a dead one costs us 2.5s once.
async function pageRendererAlive(page, timeoutMs = 2500) {
  let url;
  try { url = page.url(); } catch { return null; }      // null = could not even ask
  if (!url) return null;
  let client = null;
  try {
    const { RawCDP } = require('./rawcdp');
    const targets = await require('./rawcdp').getJSON(`${CDP}/json/list`);
    const t = (Array.isArray(targets) ? targets : [])
      .find((x) => x.type === 'page' && x.url === url);
    if (!t || !t.webSocketDebuggerUrl) return null;
    client = new RawCDP(CDP);
    await client._connect(t.webSocketDebuggerUrl);
    await client.send('Runtime.evaluate', { expression: '1', returnByValue: true }, timeoutMs);
    return true;
  } catch {
    return false;            // socket opened or not, the renderer did not answer
  } finally {
    try { if (client) client.close(); } catch { /* nothing to clean up */ }
  }
}

// 🔴 Reported 2026-09-06 (idifference): over a network boundary the browser websocket goes
//    half-dead AFTER a clean connect — the first goto works, then every later command times
//    out. connect()'s reconnect only fires when connectOverCDP ITSELF times out; here it
//    already succeeded, so isConnected() stays true (a one-way-dead socket never emits the
//    'close' event that flips it) and connect() reuses the dead handle forever. The symptom is
//    exactly "one goto per engine connection": a fresh socket serves one command, dies, and the
//    next request sails past the isConnected() gate onto a corpse. isConnected() is necessary
//    but not sufficient — the only proof a socket is alive is a round trip that returns.
//
//    So when a playwright round trip has just hung (the caller passes hung=true) while raw CDP
//    is instant, the socket is half-dead: drop it and reconnect ONCE. Returns true if a fresh
//    socket was established (caller should retry its operation), false otherwise (leave the
//    caller's own error path to run). Reuses connect()'s engine-wide one-shot guards so a
//    socket that will not recover does not reconnect on every request.
async function reviveIfHalfDead(hung) {
  if (!hung) return false;
  if (reconnectFailed || reconnecting) return false;   // a reconnect already ran / is running
  if (!await rawCdpAlive()) return false;              // Chrome is genuinely gone — not half-dead
  reconnecting = true;
  console.error(`[revive] ${new Date().toISOString()} a round trip hung while raw CDP is instant — the browser socket is half-dead; dropping it and reconnecting once`);
  try {
    const b = browser;
    if (b) {
      const closed = b.close().catch(() => {});        // a half-dead close can reject late; swallow it
      await Promise.race([closed, new Promise((r) => { setTimeout(r, 2000); })]);
    }
    // 🔴 Only if no other request attached a fresh one during that wait — nulling it would
    //    leave it open, kept by nobody.
    if (browser === b) { browser = null; ctx = null; tabs.clear(); }
  } finally {
    reconnecting = false;
  }
  try {
    await connect();                                   // one-shot + wall-clock-bounded already
  } catch { /* fall through to the degraded-mark below */ }
  if (browser && browser.isConnected()) return true;
  // 🔴 Reconnect did not produce a live browser (idifference 2026-09-06). We dropped the handle
  //    to null above, so we must NOT return to a caller that will dereference it — getTab would
  //    walk into pickContext()'s browser.contexts() and crash with "Cannot read properties of
  //    null (reading 'contexts')". A revive that could not reattach means the engine is degraded
  //    (half-dead and a fresh socket will not open — utility-world buildup): mark it so the
  //    caller routes to the raw-CDP fallback, exactly as connect()'s own failure path does.
  reconnectFailed = true;
  return false;
}

// 🔵 A sentinel error meaning "playwright is unusable for this request — retry it on the raw-CDP
//    fallback". getTab throws this instead of dereferencing a null browser; act() catches it and
//    reroutes to actViaRawCDP. Carrying a marker (not a string match) keeps the routing explicit.
function needsFallbackError() {
  const err = new Error('playwright connection is down — routing this request to the raw-CDP fallback');
  err.needsFallback = true;
  return err;
}

// 🔴 Reported 2026-09-06 (idifference): the raw-CDP fallback was a ONE-WAY door. Once
//    reconnectFailed is set, act() returns actViaRawCDP before ever calling connect() — and
//    connect() was the only place that cleared the flag. So on a machine where the playwright
//    connection is intermittent (it died once, then recovered), the engine stayed stuck in the
//    fallback forever: every command ran raw CDP, which cannot open a tab, so `no tab stamped`
//    blocked everything even though playwright was answering again.
//
//    So before taking the fallback, try to climb back out: attempt a fresh connect. connect()
//    skips its reconnect branch while reconnectFailed is set, but a plain connectOverCDP on a
//    null handle is exactly what we want here — if playwright has recovered it returns fast and
//    we clear the flag and rejoin the normal path; if it is still dead it times out and we fall
//    through to the fallback as before. This runs ONLY while reconnectFailed is set (already the
//    degraded state), so the normal path pays nothing. One attempt, bounded by connectOnce()'s own
//    wall-clock guard; concurrent callers share that one attach (connectOverCDPBounded).
async function tryRecoverFromFallback() {
  if (!reconnectFailed || reconnecting) return false;
  // 🔴 When the operator pinned this engine to raw CDP, do not keep trying to climb out —
  //    each attempt spends the full connect timeout before failing, on every request, and
  //    the pin exists precisely because that pairing is known not to work here.
  if (process.env.WBROWSER_FORCE_RAWCDP === '1') return false;
  // If Chrome is not even answering raw CDP, playwright will not connect either — skip the
  // (bounded but non-zero) attempt and let the fallback's own probe report the dead Chrome.
  if (!await rawCdpAlive()) return false;
  // 🔴 Look again after that await: another request may have recovered meanwhile, and the
  //    close below would then drop the browser it just attached.
  if (!reconnectFailed) return !!(browser && browser.isConnected());
  if (reconnecting) return false;
  reconnecting = true;
  try {
    // Drop any stale handle so the attach below is fresh instead of trusting isConnected()
    // on a corpse (the half-dead case). A fresh socket is the only proof playwright is back.
    if (browser) { const b = browser; b.close().catch(() => {}); }
    browser = null; ctx = null; tabs.clear();
  } finally {
    reconnecting = false;
  }
  // 🔴 Hold the fresh handle in a LOCAL, not the shared `browser`, until it is fully wired.
  //    connectOverCDPBounded() awaits, and during that await another request can set the
  //    shared `browser` to null (before 0.42.1 an old connection's 'disconnected' could too) — then
  //    `browser.contexts()` below crashes on null even though THIS attach succeeded (idifference
  //    2026-09-06, engine.js:335). Reading contexts off the local is immune to that race.
  let b;
  try {
    b = await connectOverCDPBounded();
  } catch { return false; }                            // still dead — caller uses the fallback
  if (!b) return false;
  const c = b.contexts()[0];
  if (!c) { b.close().catch(() => {}); return false; }
  browser = b; ctx = c;
  tabs.clear();
  b.on('disconnected', () => { if (browser === b) { browser = null; ctx = null; tabs.clear(); } });
  clearDegraded();
  console.error(`[recover] ${new Date().toISOString()} playwright reconnected — leaving the raw-CDP fallback`);
  return true;
}

// The CDP connection can drop (Chrome quits / restarts). Check on every request
// whether it is still alive and reattach if it died — so we never fail silently
// on a dead handle.
async function connect(_reconnecting) {
  if (browser && browser.isConnected()) { clearDegraded(); return; }
  try {
    browser = await connectOverCDPBounded();
  } catch (e) {
    // 🔴 A connect timeout here usually is not a dead Chrome. Say what it actually is,
    //    because the raw message sends people to restart a browser that is working fine.
    //
    //    Every unclean engine exit leaves one playwright "utility world" per frame
    //    inside Chrome (see the shutdown handler at the bottom). They accumulate, and
    //    each one replays an executionContextCreated event on the next connect, so
    //    attaching gets slower until it cannot finish. Measured 2026-08-25: 723 stale
    //    worlds, connect impossible, while a raw CDP command still answered in 7ms.
    //
    //    Only restarting Chrome clears them — the worlds live in its memory. Playwright
    //    will not report them, so if we do not name it here nobody can find it: every
    //    other check (HTTP, websocket, /json/list, Chrome's own "Responding") passes.
    // Both the built-in "Timeout N ms exceeded" and our own wall-clock backstop ("did not
    // return within Nms") land here: Chrome may be answering raw CDP while the attach hangs,
    // and the response is the same — one reconnect to tell a half-dead socket from world
    // buildup. The recursive connect(true) below is bounded by the same backstop, so a second
    // hang now fails fast instead of hanging forever (the original bug: reported 2026-09-05).
    if (/Timeout .* exceeded/i.test(e.message || '') || /did not return within/.test(e.message || '')) {
      const reachable = await rawCdpAlive();
      if (reachable && !_reconnecting && !reconnectFailed && !reconnecting) {
        // 🔵 Two different faults look identical here — a connectOverCDP timeout while
        //    Chrome answers raw CDP — and they want opposite responses:
        //      • utility-world buildup: only a Chrome restart clears it; reconnecting
        //        just adds another world and fails again.
        //      • a half-dead browser websocket: the socket playwright holds went silently
        //        one-way (proxy recycle / idle timeout — common when the CDP link crosses
        //        a network boundary, e.g. Windows Chrome ↔ WSL2 over Tailscale). Reported
        //        2026-09-04: connectOverCDP timed out for hours while raw CDP stayed instant.
        //        A single fresh connectOverCDP on a NEW socket recovers it.
        //    So try to reconnect exactly ONCE: a fresh attach (any stale handle is dropped). If
        //    that succeeds it was half-dead (recovered); if it times out again it is world
        //    buildup, and only then do we tell the caller to restart Chrome. The one retry
        //    costs one extra world, which is the price of telling the two apart.
        // 🔴 Mark "in progress" BEFORE the await, so concurrent requests that arrive while
        //    this reconnect is running see it and do not each launch their own.
        // 🔴 Our own attach failed, so a connected `browser` here was attached by another
        //    request while we waited on rawCdpAlive(): it is fresh, use it — closing it
        //    would throw away a working connection and attach yet another.
        if (browser && browser.isConnected()) return;
        reconnecting = true;
        console.error(`[reconnect] ${new Date().toISOString()} connectOverCDP timed out but raw CDP is up — reconnecting once`);
        try {
          // 🔵 A half-dead browser still reports connected, so it returned above; what can be
          //    left here is a handle that already disconnected. The close stays guarded anyway:
          // 🔴 Closing a half-dead browser can hang forever waiting for a CDP reply that
          //    never comes (puppeteer #5331), and worse, playwright may reject the close in
          //    the BACKGROUND after we have moved on — an unhandled rejection that took the
          //    whole engine down mid-request (reported 2026-09-04: empty body, port dead,
          //    only [act-error] restart-Chrome in the log, no rawcdp error → it died before
          //    the fallback). So: attach a catch to the close promise so a late rejection is
          //    swallowed, and do not await it past a short timeout.
          const b = browser;
          if (b) {
            const closed = b.close().catch(() => {});   // catch handles a late background reject
            await Promise.race([closed, new Promise((r) => { setTimeout(r, 2000); })]);
          }
          if (browser === b) { browser = null; ctx = null; }
          return await connect(true);
        } finally {
          reconnecting = false;   // clear whether the reconnect succeeded or threw
        }
      }
      // 🔴 The reconnect ATTEMPT itself (_reconnecting) must fall through to the block
      //    below so it sets reconnectFailed and throws the restart message — it must NOT be
      //    treated as "a reconnect is in flight, retry". Only OTHER requests that arrived
      //    while a reconnect is running get the transient 503. Without excluding
      //    _reconnecting here, the retry's own failure returned 503 and never set the flag,
      //    so every later request reconnected again (measured: [reconnect] every ~12s).
      if (reachable && reconnecting && !_reconnecting) {
        // A reconnect is in flight (started by another request). Do NOT tell this caller to
        // restart Chrome — the attempt has not resolved yet. Ask them to retry shortly; if
        // the reconnect recovers, the retry sails through, and if it fails, the retry gets
        // the real restart-Chrome message below.
        const err = new Error('reconnecting — a fresh connection is being established; retry in a moment.');
        err.status = 503;
        throw err;
      }
      if (reachable) {
        // 🔴 Reached here only after the reconnect above already failed — so it is not a
        //    half-dead socket (a fresh one would have worked). Remember that, engine-wide,
        //    so the NEXT request does not reconnect again: without this the "once" is
        //    once-per-request and the log fills with [reconnect] (measured: 68 times).
        //    A later successful connect() clears it.
        reconnectFailed = true;
        // 🔴 Restart the ENGINE first, not Chrome. Reported 2026-09-04 (idifference): the
        //    stale state that blocks connectOverCDP can live in the engine's playwright
        //    client, not (only) in Chrome — restarting Chrome left the symptom while
        //    `wb down && wb up` cleared it. The old message said "restart Chrome" first,
        //    which is the heavy, tab-killing move (it closes a window that may be the
        //    master's or another agent's) — and when both Chrome and the engine are alive
        //    with just a stale link, `wb up` is a no-op that changes nothing. So: engine
        //    restart first (light, touches nobody else's tabs); Chrome restart only if that
        //    fails, and only with the master's OK.
        // 🔴 And do not retry the request — every reconnect attempt leaves another utility
        //    world behind. Measured 2026-08-25: 723 -> 911 in twenty minutes from diagnosing.
        throw new Error(
          'Do not retry. First restart the ENGINE — "wb down && wb up" — which is light and '
          + 'does not touch anyone else\'s tabs; the stale state is often in the engine\'s '
          + 'playwright connection, not Chrome. If that does not clear it, restart Chrome '
          + '(heavier — it closes open windows, which may be the master\'s or another '
          + 'agent\'s, so get the master\'s OK first): utility contexts from earlier '
          + 'connections can build up inside Chrome and only a Chrome restart clears those. '
          + `(original: ${e.message.split('\n')[0]})`,
        );
      }
    }
    throw e;
  }
  // 🔴 The attach above assigns the shared `browser`, and connectOverCDPBounded() awaits.
  //    A PREVIOUS connection's 'disconnected' handler once nulled it (the handlers now check
  //    identity, and the assignment and this read share a tick), so this guard should no
  //    longer fire. It stays because a null here would crash `browser.contexts()` (idifference 2026-09-06: `Cannot read
  //    properties of null (reading 'contexts')` five minutes into a fresh engine, while Chrome
  //    was being killed and restarted so 'disconnected' events were in flight). Pure defence:
  //    with no `b`, mark degraded and let the caller fall back rather than dereference null.
  const b = browser;
  if (!b) { reconnectFailed = true; throw needsFallbackError(); }
  ctx = b.contexts()[0];
  // A browser with no context is unusable: close it rather than keep it as if attached.
  if (!ctx) { browser = null; b.close().catch(() => {}); throw new Error('CDP has no context — Chrome is in a bad state.'); }
  tabs.clear();
  // 🔴 Only if it is still the browser in use: an old connection closing late must not null a
  //    live one (that sent the next request to attach yet again).
  b.on('disconnected', () => { if (browser === b) { browser = null; ctx = null; tabs.clear(); } });
}

// 🔴 If the user has several profiles open, the same CDP shows windows for
//    multiple accounts at once. Grabbing "the first tab" means working under the
//    wrong account — which leads to real incidents like sending mail from the
//    wrong account. So we pick the account explicitly.
//
//    When attached over CDP, playwright gives a separate BrowserContext per
//    profile. contexts()[i] maps 1:1 to a profile, so we identify the account by
//    its context.
let ctxAccounts = new Map();      // BrowserContext -> account string (only once determined)

// 🔵 Console / network records. Kept per page in a ring buffer.
//    Records survive navigation (needed to see what broke things).
const RING = 300;                 // max entries kept per page
const pageLogs = new WeakMap();   // Page -> { requests: [] }

function logsOf(page) {
  if (!pageLogs.has(page)) pageLogs.set(page, { requests: [] });
  return pageLogs.get(page);
}

function push(arr, item) {
  arr.push(item);
  if (arr.length > RING) arr.shift();
}

// Console lines and uncaught exceptions, read on request. Chrome buffers them per document and
// replays the buffer when the Runtime domain is enabled, so enabling it for a moment gets what
// was already logged without holding it open (a page can notice it while it is on).
// 🔴 Only the current document's lines — Chrome drops the buffer on navigation.
async function readConsole(page) {
  const out = { console: [], errors: [] };
  const s = await page.context().newCDPSession(page);
  try {
    s.on('Runtime.consoleAPICalled', (e) => {
      const top = ((e.stackTrace || {}).callFrames || [])[0] || {};
      push(out.console, {
        type: e.type,
        text: (e.args || []).map((v) => ('value' in v ? (typeof v.value === 'string' ? v.value : JSON.stringify(v.value))
          : v.unserializableValue || v.description || v.type)).join(' ').slice(0, 2000),
        url: top.url || '', line: top.lineNumber, at: new Date(e.timestamp).toISOString(),
      });
    });
    s.on('Runtime.exceptionThrown', (e) => {
      const d = e.exceptionDetails;
      const full = (d.exception && d.exception.description) || d.text || '';
      push(out.errors, {
        message: full.split('\n')[0].slice(0, 2000),
        stack: full.split('\n').slice(0, 5).join('\n'),
        at: new Date(e.timestamp).toISOString(),
      });
    });
    await s.send('Runtime.enable');
    await new Promise((r) => { setTimeout(r, 150); });   // the replay arrives as events
    await s.send('Runtime.disable');
  } finally { await s.detach().catch(() => {}); }
  return out;
}

// Attach listeners to a page only once. Attaching twice duplicates every log entry.
const wired = new WeakSet();
function wireLogging(page) {
  if (wired.has(page)) return;
  wired.add(page);
  const L = logsOf(page);

  // Failed requests — 404 / CORS / network errors
  page.on('requestfailed', (req) => {
    push(L.requests, {
      url: req.url().slice(0, 300),
      method: req.method(),
      failure: (req.failure() || {}).errorText || '',
      at: new Date().toISOString(),
    });
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      push(L.requests, {
        url: res.url().slice(0, 300),
        method: res.request().method(),
        status: res.status(),
        at: new Date().toISOString(),
      });
    }
  });
}

// 🔵 The profile folder name is the last segment of the path chrome://version shows.
//    That path uses \ on Windows and / on Linux and macOS — split on both. Splitting on \
//    alone handed Linux callers the whole path where a name was expected, and an account
//    hint naming the folder ("Default", "Profile 3") could then never match.
function profileNameOf(p) {
  return (p || '').split(/[\\/]/).pop() || '';
}

async function accountOf(context) {
  if (ctxAccounts.has(context)) return ctxAccounts.get(context);
  // Open chrome://version in that context and read the profile path.
  // Do it once and cache it — doing it on every request is slow.
  let acc = null;
  let probe = null;
  let reuse = null;
  try {
    // 🔵 If a chrome://version tab is already open, reuse it. Opening a new one
    //    every time piles up tabs.
    reuse = context.pages().find((p) => !p.isClosed() && p.url().startsWith('chrome://version'));
    probe = reuse || await context.newPage();
    if (!reuse) {
      await probe.goto('chrome://version', { waitUntil: 'domcontentloaded', timeout: 8000 });
    }
    const text = await probe.evaluate(() => document.body.innerText);
    // 🔵 Match only the 'Profile Path' row. The Command Line row contains the same
    //    path, so matching too broadly drags in the whole flag list (measured 2026-08-23).
    //    (The Korean alternative in the regex below matches Chrome's Korean UI — do not remove it.)
    // 🔵 Paths contain spaces ("Profile 1", "User Data"). Cutting at whitespace
    //    truncates to 'Profile' and reports the wrong account (measured 2026-08-23).
    //    Capture to end of line and only trim trailing whitespace.
    const m = text.match(/(?:프로필 경로|Profile Path)\s*[:\s]\s*([A-Za-z]:\\[^\r\n]+)/);
    acc = m ? m[1].trim() : null;
  } catch { /* if unreadable leave it null — we do not guess */ } finally {
    // Close only the tab we opened. Never close a tab the user opened.
    // 🔴 Judge by "we opened it", not by its URL: a goto that timed out leaves the tab on
    //    about:blank, and a URL check then left it open for good.
    if (probe && probe !== reuse && !probe.isClosed()) {
      try { await probe.close(); } catch { /* noop */ }
    }
  }
  ctxAccounts.set(context, acc);
  return acc;
}

// Pick a context by account hint (part of an email / a profile name).
// strict=true throws when nothing matches (the user named the account explicitly).
// strict=false falls back to the default window (the account was inferred from the mapping).
async function pickContext(hint, strict) {
  const all = browser.contexts();
  if (!hint) return ctx || all[0];
  const wanted = String(hint).toLowerCase();
  for (const c of all) {
    const path = (await accountOf(c)) || '';
    if (path.toLowerCase().includes(wanted)) return c;
    // Also allow matching by profile folder name (Profile 3, Default)
    const prof = profileNameOf(path);
    if (prof.toLowerCase() === wanted) return c;
  }
  if (strict) {
    // 🔴 If the user named an account and that window is not open, fail —
    //    stopping is better than working under the wrong account.
    throw new Error(`No window is open for the '${hint}' account. `
      + `Open that profile in Chrome and try again (check with ./wb windows).`);
  }
  return ctx || all[0];
}

// Title of a page, capped. 🔴 `page.title()` waits for a ready document, so one tab that is
//    mid-navigation would otherwise stall the whole tab listing. A missing title is fine.
async function titleOf(page) {
  try {
    return await Promise.race([
      page.title(),
      new Promise((res) => { setTimeout(() => res(''), 800); }),
    ]);
  } catch { return ''; }
}

async function getTab(name, accountHint, strict, agent, mustExist = false, _revived = false) {
  await connect();
  const tabName = name || 'main';
  // 🔵 Partition tabs per agent — if I overwrite a tab another agent was using,
  //    the two pieces of work tangle (agents run in parallel).
  //
  // 🔴 The account is deliberately NOT part of the key. It used to be, and that was a bug:
  //    `act()` only resolves an account when the command carries a URL, so `goto` produced
  //    the key `a::work@x::main` while the very next `read` produced `a::::main`. Same tab,
  //    two keys — the second lookup missed, opened a fresh page, and the caller found
  //    about:blank where its page had been. Measured 2026-08-24.
  const key = `${agent || ''}::${tabName}`;
  const existing = tabs.get(key);
  if (existing && !existing.isClosed()) {
    // 🔴 Open is not the same as alive. `isClosed()` only catches tabs that went away;
    //    a tab can stay in the list and answer nothing at all. Measured 2026-08-31:
    //    navigating to a large text/plain file left the tab with an empty URL and a
    //    renderer that never replied — every later command, including `eval 1+1`,
    //    timed out with no explanation, and raw CDP hung on that tab too. The engine
    //    was healthy and said so; it was holding a dead tab.
    //    So knock before reusing. One cheap round trip beats an unexplained hang.
    // 🔴 1500ms was hardcoded, and on a busy machine that is not "dead", it is "slow".
    //    Measured 2026-10-01 at load 41: Chrome answered raw CDP in 16ms while this knock
    //    kept missing its window, so healthy tabs were judged dead, the socket was dropped,
    //    and the engine bounced between playwright and the fallback — which looked from
    //    outside like "the browser randomly stops working". Slow is not dead (the same
    //    distinction `/health` already makes for its own probe).
    //    🔵 Tunable for loaded hosts; the default stays snappy for normal ones.
    const KNOCK_MS = Number(process.env.WBROWSER_KNOCK_TIMEOUT || 4000);
    const alive = await Promise.race([
      existing.evaluate(() => true).catch(() => false),
      new Promise((res) => { setTimeout(() => res(false), KNOCK_MS); }),
    ]);
    if (alive) return existing;
    // Closed a moment ago over HTTP and playwright is only now hearing of it: not a dead socket.
    if (!existing.isClosed()) await new Promise((r) => { setTimeout(r, 300); });
    if (existing.isClosed()) { tabs.delete(key); return getTab(name, accountHint, strict, agent, mustExist, _revived); }
    // 🔴 The knock did not answer. Two very different causes, and they want opposite responses:
    //      • a dead TAB (the renderer stopped) — drop it and open a fresh one (below).
    //      • a half-dead browser SOCKET — the knock hangs because the whole websocket is
    //        one-way dead, and opening a new tab would hang identically on the same socket.
    //        This is the "one goto per engine connection" report (idifference 2026-09-06):
    //        the first command works, the socket dies, and every later command lands here.
    //    Tell them apart the only way that is decisive: if Chrome still answers raw CDP
    //    instantly, the tab did not kill the socket — the socket is half-dead. Reconnect once
    //    and retry the whole lookup on the fresh socket. reviveIfHalfDead is one-shot
    //    engine-wide, and _revived caps the retry, so a socket that will not come back falls
    //    through to the normal "open a fresh tab" path instead of looping.
    if (!_revived) {
      const revived = await reviveIfHalfDead(true);
      if (revived) return getTab(name, accountHint, strict, agent, mustExist, true);
      // 🔴 revive failed AND marked the engine degraded (reconnectFailed). browser is now null —
      //    do NOT fall through to pickContext(), which would dereference it. Signal the caller to
      //    route this request to the raw-CDP fallback (idifference 2026-09-06: `go` worked, the
      //    socket died, and the next read/eval crashed here with "Cannot read ... null contexts").
      if (reconnectFailed) throw needsFallbackError();
    }
    tabs.delete(key);
    try { await existing.close({ runBeforeUnload: false }); } catch { /* already gone */ }
  }

  // 🔴 connect()/revive can leave browser null on a failed reconnect. Guard before every path
  //    that dereferences it — pickContext() calls browser.contexts() straight away. Without this
  //    a null browser surfaced as "Cannot read properties of null (reading 'contexts')" instead
  //    of the fallback (idifference 2026-09-06).
  if (!browser) { reconnectFailed = true; throw needsFallbackError(); }

  const targetCtx = await pickContext(accountHint, strict);

  // 🔴 The map above is memory only, so an engine restart forgets every tab it was driving —
  //    while those tabs are still sitting open in Chrome. Without this the agent opens a
  //    fresh tab and abandons the one holding its work. Measured 2026-08-24: after a restart
  //    a tab named 'research' was left on a GitHub page and a blank one took its place.
  //
  //    So before opening anything, look the open tabs up in owners.js, which survives the engine dying.
  for (const p of targetCtx.pages()) {
    if (p.isClosed()) continue;
    try {
      // 🔴 Capped inside targetIdOf — a probe that misses is fine (we just open a new tab); a
      //    probe that hangs blocks every request (measured 2026-08-24).
      const tid = await targetIdOf(p);
      const owner = tid && owners.get(CDP, tid);
      // 🔵 Restore the tab's permanent id, so an engine restart does not renumber it.
      if (owner && Number.isInteger(owner.id) && !tabIds.has(p)) {
        tabIds.set(p, owner.id);
        if (owner.id > tabSeq) tabSeq = owner.id;   // never hand out an id already in use
      }
      if (owner && owner.agent === (agent || '') && owner.tab === tabName) {
        tabs.set(key, p);
        wireLogging(p);
        return p;
      }
    } catch (e) { if (/^owners:/.test(e.message)) throw e; /* the tab went away — skip it */ }
  }
  // 🔴 Every tab an agent drives is a tab the agent opened. Including 'main'.
  //
  //    'main' used to inherit whatever page was already open, on the reasoning that the
  //    agent should land on a logged-in screen instead of a blank one. That reasoning was
  //    wrong, and the bug it caused is the one this whole design exists to prevent:
  //    the page it inherited was usually the one the human was reading. The agent then
  //    clicked and typed into the human's tab and relabelled its title.
  //
  //    Measured 2026-08-24: the human was reading Naver's newsstand; an agent issued a
  //    plain `read` with no tab name and got that page back, retitled [agentMain].
  //
  //    Inheriting cannot be made safe by checking which pages are "taken", because a tab
  //    the human opened by hand is claimed by nobody — it looks free by every test we can
  //    run. So we stop guessing: an agent gets its own page and never adopts one.
  //
  // 🔴 Before opening another, clear out tabs agents left behind. Without this they pile
  //    up — a session that keeps naming new tabs (or reopens after one dies) can reach
  //    30-40 open tabs in a short sitting, which wastes memory and, via the per-tab
  //    utility world, slows every later connect. Requested by the master 2026-09-04
  //    ("it keeps opening tabs").
  // 🔴 We are about to OPEN a fresh (about:blank) tab because none matched this key. That is
  //    right for a goto/newtab (they immediately navigate it). But a command with NO navigation
  //    — eval/read/click/press/type — that lands here would run on a blank page and return an
  //    empty result with no error: the silent failure reported 2026-09-05 (idifference), where
  //    a `goto` with no tab name and an `eval {tab:"login"}` hit two different keys, and the
  //    eval quietly read about:blank. So when the caller says a page must already exist, refuse
  //    to conjure a blank one and say which tab is empty.
  if (mustExist) {
    const err = new Error(
      `no page for tab '${tabName}'${agent ? ` (agent '${agent}')` : ''} — this command does `
      + `not open a page, so there is nothing to act on. A tab exists only after a 'go' opened `
      + `it; opening a blank one and running on it would silently return nothing. Use the same `
      + `tab name on your 'go' and this command, or send 'go' first.`
      + tablife.closedNote(agent));
    err.status = 404;
    throw err;
  }
  const old = tablife.tabsOf(CDP, agent);
  await reapAgentTabs(targetCtx, agent);
  // 🔵 The session is shared, so a new tab is already logged in — that was the real point
  //    of inheriting, and opening a tab keeps it. What is lost is only that the agent
  //    starts on about:blank instead of a page, which every caller follows with a goto.
  try {
    const live = await require('./rawcdp').getJSON(`${CDP}/json/list`);
    owners.prune(CDP, live.map((t) => t.id));
  } catch (e) { if (/^owners:/.test(e.message)) throw e; /* Chrome did not list — prune next time */ }
  const page = recordOpened(await targetCtx.newPage());
  tabs.set(key, page);
  wireLogging(page);       // start recording console / errors / failed requests from here on
  await recordOwner(page, agent, tabName);     // on record before the goto, which may fail
  await closeOld(agent, old, key);   // one tab per agent — after opening, so Chrome never runs out of tabs
  return page;
}

// Close tabs that agents opened and no longer need. Two rules, both conservative:
//   1. an agent tab that has gone to about:blank is dead — close it (this is exactly the
//      abandoned-tab state a failed operation leaves behind).
//   2. if more than MAX_AGENT_TABS of them are still alive, close the oldest first
//      (by permanent id — the lowest id is the oldest) until we are back under the cap.
// 🔴 Only this agent's tabs and strays nobody is recorded for. Another agent's tab, one a person
//    handed over, and one a person asked to keep are never touched here.
// 🔴 A tab is "an agent's" ONLY if owners.js has it. A tab the human
//    opened, or a login tab, is not on record and is never counted and never closed.
const MAX_AGENT_TABS = 8;
// 🔴 The engine's own record of the tabs it opened. Asking the page ("do you carry our
//    mark?") is the only way to recognise a tab opened before this engine started, but it is
//    a question a busy page cannot answer: with a 600ms budget and the machine at load 26-47,
//    every page timed out, every page was counted as "not ours", and the cap closed nothing.
//    Reported 2026-10-12 (zalman): 107 agent tabs open against a cap of 8, until playwright's
//    attach and then raw CDP both stopped answering. A tab this engine created is ours for
//    certain — no question needed — so it is counted whether or not it answers.
const openedPages = new Set();
function recordOpened(page) {
  openedPages.add(page);
  page.once('close', () => { openedPages.delete(page); });
  return page;
}
async function reapAgentTabs(ctx, agent) {
  const marked = [];
  for (const p of ctx.pages()) {
    if (p.isClosed()) continue;
    let info = null;
    try {
      info = await Promise.race([
        p.evaluate(() => ({ url: location.href })),
        new Promise((res) => { setTimeout(() => res(null), 600); }),
      ]);
    } catch { /* chrome:// / cross-origin — cannot ask, so treat as not-ours */ }
    const waiting = recording.has(p);
    const tid = (await targetIdOf(p)) || targetIds.get(p);   // the record may have got it meanwhile
    const rec = tid && owners.get(CDP, tid);
    // 🔴 not opened by us and not on record → not an agent tab → leave it
    if (!openedPages.has(p) && !rec) continue;
    if (!rec && (waiting || recording.has(p))) continue;   // its owner is still being recorded — not a leftover
    if (rec && (rec.taken || tablife.keptNow(rec) || rec.agent !== (agent || ''))) continue;
    // A page that did not answer is not known to be blank, so it is only ever capped, never
    // closed as dead.
    marked.push({ page: p, id: tabIds.get(p) || 0, blank: !!info && (info.url || '') === 'about:blank' });
  }
  // rule 1: dead (about:blank) agent tabs
  for (const t of marked.filter((t) => t.blank)) {
    try { await t.page.close({ runBeforeUnload: false }); } catch { /* already gone */ }
  }
  // rule 2: cap the survivors, oldest id first
  const alive = marked.filter((t) => !t.blank).sort((a, b) => a.id - b.id);
  const over = alive.length - MAX_AGENT_TABS;
  for (let i = 0; i < over; i += 1) {
    try { await alive[i].page.close({ runBeforeUnload: false }); } catch { /* already gone */ }
  }
}

// Summarize the page structure — so we drive by selector, not by coordinates.
// Coordinate-based driving silently clicks the wrong place when the window size
// or scroll position changes.
async function summarize(page) {
  // 🔵 The document can be replaced mid-read (the last command's submit is still landing). A read
  //    has no side effect, so read the new document, once.
  try { return await summarizeOnce(page); } catch (e) {
    if (!/Execution context was destroyed/.test(e.message)) throw e;
    await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    return summarizeOnce(page);
  }
}
async function summarizeOnce(page) {
  return page.evaluate(`(${summaryInPage})(${secretfield.isSecret})`);
}
// Runs IN THE PAGE. `secret` is secretfield.isSecret, sent along with it.
function summaryInPage(secret) {
    const txt = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const links = [...document.querySelectorAll('a[href]')].filter(vis).slice(0, 20)
      .map((a) => ({ text: txt(a.innerText), href: a.href })).filter((x) => x.text);
    const buttons = [...document.querySelectorAll('button, input[type=submit], [role=button]')]
      .filter(vis).slice(0, 15)
      .map((b) => txt(b.innerText || (/^(button|submit|reset)$/i.test(b.type || '') ? b.value : ''))).filter(Boolean);
    // 🔴 contenteditable counts as an input. Rich composers — X, Slack, Notion, most
    //    comment boxes — are divs, so a list of input/textarea/select shows the page as
    //    having nowhere to type. Measured 2026-08-25: X's composer never appeared here,
    //    and the agent went hunting for a selector that `read` should have handed it.
    //
    //    🔴 And report what each field currently holds. Without it there is no way to
    //    check that typing landed except to evaluate against the element yourself — and
    //    picking the wrong element is exactly the mistake this is meant to prevent.
    const editable = [...document.querySelectorAll('[contenteditable=""], [contenteditable=true]')]
      // 🔵 Skip the aria-hidden duplicate: rich editors mount a second, inert copy of the
      //    field with the same attributes. It is empty, it is *not* what the user sees,
      //    and reading it reports an empty box while the real one holds text.
      .filter((n) => !n.closest('[aria-hidden=true]'));
    const inputs = [...document.querySelectorAll('input, textarea, select'), ...editable]
      .filter(vis).slice(0, 15)
      .map((i) => {
        const isEditable = i.isContentEditable;
        const val = isEditable ? (i.innerText || '') : (i.value || '');
        // 🔴 A secret field says whether it is filled — not what with, nor how long it is.
        const hold = secret(i) ? { value: val ? '(filled)' : '', secret: true }
          : { value: val.length > 80 ? `${val.slice(0, 80)}…` : val, length: val.length };
        return {
          tag: isEditable ? 'editable' : i.tagName.toLowerCase(),
          type: i.type || '', name: i.name || '',
          id: i.id || '',
          placeholder: i.placeholder || i.getAttribute('aria-label')
            || i.getAttribute('data-testid') || '',
          ...hold,
        };
      })
      .filter((x) => x.name || x.id || x.placeholder || x.tag === 'editable');
    // 🔴 A page is not only text. An agent that reads a post and reports "here is what it
    //    says" while a 41-second video sits on screen has not read the post — it has read
    //    half of it and does not know that. Measured 2026-09-27 on an X post: text and
    //    metrics came through, the video was invisible to `read`, and the honest answer
    //    ("I cannot see the video") only appeared because someone asked.
    //    So report media the same way we report inputs: what is here, and is it reachable.
    //    🔵 A <video> whose src is a blob: URL cannot be fetched by URL — the page built it
    //    in memory. Say so explicitly and name the way out (`wb video`), because "blob:…"
    //    on its own reads like a URL you could try, and the next agent will try it.
    const media = (() => {
      const images = [...document.querySelectorAll('img')]
        .filter((i) => vis(i) && i.naturalWidth >= 150 && i.naturalHeight >= 150
                       && i.src && !i.src.startsWith('data:'))
        .slice(0, 12)
        .map((i) => ({ src: i.src, alt: txt(i.alt), w: i.naturalWidth, h: i.naturalHeight }));
      const videos = [...document.querySelectorAll('video')].filter(vis).slice(0, 6)
        .map((v) => {
          const src = v.currentSrc || v.src || '';
          return {
            src: src.slice(0, 200),
            // 🔵 The poster is a real, fetchable image even when the stream is a blob —
            //    it is the single most useful thing an agent can still reach.
            poster: (v.poster || '').slice(0, 200),
            seconds: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null,
            w: v.videoWidth || null,
            h: v.videoHeight || null,
            blob: src.startsWith('blob:'),
          };
        });
      if (!images.length && !videos.length) return undefined;
      const out = {};
      if (images.length) out.images = images;
      if (videos.length) {
        out.videos = videos;
        if (videos.some((v) => v.blob)) {
          out.note = 'A video here is a blob: URL — it cannot be downloaded by that URL. '
            + 'Run `wb video` on this page to get the real stream and frames you can look at.';
        }
      }
      return out;
    })();
    // 🔴 Never return document.cookie (session-hijacking vector).
    return {
      title: document.title,
      url: location.href,
      h1: txt((document.querySelector('h1') || {}).innerText),
      // 🔴 Do not use txt() here — that helper truncates at 60 chars (it is for labels).
      //    Clean up the body text separately. Otherwise text is always 60 chars
      //    (measured 2026-08-23).
      text: (document.body ? document.body.innerText : '')
        .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000),
      links,
      buttons,
      inputs,
      media,
    };
}

// accounts.json — site↔account mapping. Read on every request (the file is small,
// and edits by the user must take effect without a restart).
function accountForUrl(url) {
  if (!url) return null;
  try {
    const fs = require('fs');
    const cfg = JSON.parse(fs.readFileSync(`${__dirname}/accounts.json`, 'utf8'));
    const host = new URL(url).hostname.replace(/^www\./, '');
    const sites = cfg.sites || {};
    // Exact match first, then walk up the parent domains (for a.b.com also check b.com)
    const parts = host.split('.');
    for (let i = 0; i < parts.length - 1; i += 1) {
      const key = parts.slice(i).join('.');
      if (sites[key]) return sites[key].account || sites[key];
    }
    return cfg.defaultAccount || null;
  } catch {
    return null;   // A broken config must not stop operation. Use the default window.
  }
}

// 🔵 The coordinate for a tab: "<browser>-<id>", e.g. "1-3". The id is the permanent
//    per-tab counter (tabIds), NOT the tab's current position — position renumbers
//    when a tab closes, which is exactly what made "[1-3]" ambiguous. A tab keeps its
//    id from when it was opened until it is closed, and the number is never reused.
const tabIds = new WeakMap();     // Page -> its permanent id
function idOf(page) {
  if (!tabIds.has(page)) tabIds.set(page, nextTabId());
  return tabIds.get(page);
}
// Chrome's own id for a tab. Capped: a hung tab must not stall whoever is scanning.
const targetIds = new WeakMap();
// 800ms for a reply that only needs the id in passing. Recording an owner waits longer (OWNER_ID_MS).
async function targetIdOf(page, ms = 800) {
  if (targetIds.has(page)) return targetIds.get(page);
  const ask = (async () => {
    const s = await page.context().newCDPSession(page);
    try {
      const { targetInfo } = await s.send('Target.getTargetInfo');
      targetIds.set(page, targetInfo.targetId);
      return targetInfo.targetId;
    } finally { s.detach().catch(() => {}); }
  })().catch(() => null);
  let timer;
  return Promise.race([ask, new Promise((r) => { timer = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(timer));
}
// 🔴 A tab on no record is skipped by the idle sweep, and once the engine that opened it restarts
//    nothing closes it. At load ~400 Chrome took longer than 800ms to
//    give an id, the record was dropped, and 577 tabs piled up in 58 hours (2027-01-02). So the
//    record waits longer — the command is slower on a choking host, instead of leaving a tab for good.
const OWNER_ID_MS = 15000;

async function recordedDriver(page) {
  const tid = await targetIdOf(page);
  const r = tid && owners.get(CDP, tid);
  return r ? `${r.agent}::${r.tab}` : null;
}

// Record whose tab this is — outside the page (owners.js), so the site cannot see it.
// Returns false when Chrome did not give an id in time; the caller says so.
// A page the agent's tab opens (target=_blank, window.open) is the agent's too: reachable as tab
// 'popup', and closed with the rest. Not for a tab a person handed over — that click may be theirs.
const adopting = new WeakSet();
const adoptions = new Set();       // popups being recorded right now
function adoptPopups(page) {
  if (adopting.has(page)) return;
  adopting.add(page);
  const adopt = async (p) => {
    try {
      const tid = await targetIdOf(page);
      const own = tid && owners.get(CDP, tid);
      if (!own || own.taken) return;
      // One popup at a time: the one before goes (unless the popup is what opened this one).
      // ponytail: two popups whose records are both still waiting for an id do not see each other and
      //    both stay until the idle sweep. Only on a host slow enough to delay the id; fine until seen.
      const before = Object.entries(owners.load(CDP)).filter(([id, r]) => id !== tid && r.agent === own.agent && r.tab === 'popup').map(([id]) => id);
      recordOpened(p);
      tabs.set(`${own.agent}::popup`, p);
      wireLogging(p);
      await recordOwner(p, own.agent, 'popup');
      if (!tablife.isBusy(own.agent, 'popup')) await tablife.shut(CDP, own.agent, before);
    } catch (e) { console.error(`[tabs] popup: ${e.message.split('\n')[0]}`); }
  };
  page.on('popup', (p) => { const j = adopt(p); adoptions.add(j); j.finally(() => adoptions.delete(j)); });
}

// ponytail: a /release that lands while the command that opened the tab still waits for its id
//    (up to OWNER_ID_MS) can be followed by that record, so the sweep later closes the given-back
//    tab. Releasing a tab whose opening command has not answered yet is rare; guard it if seen.
// Pages whose record is on its way (up to OWNER_ID_MS): another agent's reaper must not take them.
// Counted: two commands on the same tab can both be recording it.
const recording = new WeakMap();
async function recordOwner(page, agent, tabName, taken = false) {
  recording.set(page, (recording.get(page) || 0) + 1);
  const tid = await targetIdOf(page, OWNER_ID_MS).finally(() => {
    const n = recording.get(page) - 1;
    if (n > 0) recording.set(page, n); else recording.delete(page);
  });
  if (!tid) { console.error(`[tabs] a tab of '${agent || ''}' was not recorded: Chrome gave no id for it (no answer in ${OWNER_ID_MS / 1000}s, or the tab is gone) — it will not be closed by itself`); return false; }
  // A tab a person handed over stays marked so: it is given back, never closed.
  const was = owners.get(CDP, tid);
  owners.set(CDP, tid, { agent: agent || '', tab: tabName, id: idOf(page), ...(taken || (was && was.taken) ? { taken: true } : {}),
    ...(was && was.keep && was.agent === (agent || '') ? { keep: was.keep, keptAt: was.keptAt } : {}) });
  adoptPopups(page);
  return true;
}

// 🔴 Say "nothing matches that selector" instead of letting the first real action
//    time out. Both click and type start with scrollIntoViewIfNeeded, so a selector
//    that matches nothing surfaces as `locator.scrollIntoViewIfNeeded: Timeout
//    10000ms exceeded` — which reads as a slow page, not a typo, and sends whoever
//    is debugging to look at load times.
//    Measured 2026-08-28 against a headless run: `input[name=q]` on DuckDuckGo,
//    whose search box is a *textarea*. `textarea[name=q]` and `[name=q]` both work.
//    The old message named neither the selector nor the fact that it found nothing.
// 🔵 Cheap on purpose — count() resolves immediately when there is no match, so this
//    adds a millisecond to the working path and turns a 10s dead end into an answer.
async function requireMatch(page, selector, verb) {
  let n = 0;
  try {
    n = await page.locator(selector).count();
  } catch (e) {
    // An unparseable selector is its own kind of typo — say so rather than
    // re-throwing playwright's internal wording.
    throw new Error(`${verb}: "${selector}" is not a valid selector — ${e.message.split('\n')[0]}`);
  }
  if (n === 0) {
    throw new Error(
      `${verb}: nothing on this page matches "${selector}". `
      + 'Run read first — it lists the actual selectors, and the element you want may be '
      + 'a different tag than you assumed (a search box is often a textarea, not an input).');
  }
}

// 🔴 Every key this command understands. A key that is not here is a mistake, and the
//    only safe thing to do with a mistake is say so. Reported 2026-08-31: someone read
//    the docs, sent {"action":"read"}, and got back 200 with `done: []`. Nothing ran,
//    nothing complained, and it took three attempts to work out why the page never
//    changed. A typo that returns success is worse than one that returns an error.
const KNOWN_KEYS = new Set([
  'goto', 'click', 'type', 'press', 'read', 'shot', 'eval', 'wait',
  'console', 'errors', 'network', 'tab', 'account', 'agent', 'selector',
  'newtab', 'newwindow', 'fullPage', 'limit', 'filter',
  'noAutologin', 'scope', 'googleLogin', 'video', 'maxFrames',
  'collect', 'count', 'days', 'out', 'whisper', 'noTranscript', 'idem', 'upload', 'close', 'keep', 'asked',
]);

// 🔴 What is actually running here. Reported 2026-08-31: a fix was released, pulled,
//    and still did not work — an engine started before the pull was holding the port,
//    so old code answered every request. It took someone comparing process start times
//    by hand to see it, because nothing the tool printed said which build was live.
//    `/health` now says. "Fixed but not working" should be one request to answer.
const STARTED_AT = new Date().toISOString();
const BUILD = (() => {
  try {
    // eslint-disable-next-line global-require
    const { version } = require('./package.json');
    let commit = null;
    try {
      commit = require('child_process')
        .execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString().trim();
    } catch { /* not a git checkout — the version alone still helps */ }
    return commit ? `${version} (${commit})` : version;
  } catch { return 'unknown'; }
})();

// The raw-CDP fallback lane (see the note where it is invoked in act()). Opens a fresh
// websocket to the page target for this tab, runs the command, and closes it. Deliberately
// minimal — it exists so a half-dead playwright connection does not force a Chrome restart
// mid-task. Anything it cannot do (a zero-size click target, newtab) fails loudly.
// eslint-disable-next-line global-require
const { RawCDP } = require('./rawcdp');
const evalguard = require('./evalguard');
const secretfield = require('./secretfield');
const pace = require('./pace');
const upload = require('./upload');
const fingerprint = require('./fingerprint');

// What this browser presents, looked at once per engine (fingerprint.js). { seen, warnings } | null.
let machine = null;
const STRICT_MACHINE = process.env.WBROWSER_STRICT_FINGERPRINT === '1';
// `probe` runs fingerprint.probe in the page. Says what it found; in strict mode a warning stops input.
async function checkMachine(probe, done, inputs) {
  if (!machine) {
    try {
      const seen = await Promise.race([
        probe(),
        new Promise((_, rej) => { setTimeout(() => rej(new Error('no answer in 5s')), 5000); }),
      ]);
      if (!seen) return;                             // a mobile tab — looked at on the next desktop page
      machine = fingerprint.check(CDP, seen);
      for (const w of machine.warnings) done.push(`🟡 ${w}`);
    } catch (e) {
      done.push(`fingerprint not checked: ${e.message.split('\n')[0]}`);
      if (!STRICT_MACHINE || !inputs) return;
    }
  }
  if (STRICT_MACHINE && inputs && (!machine || machine.warnings.length)) {
    const err = new Error(`no input (WBROWSER_STRICT_FINGERPRINT=1): ${machine ? machine.warnings.join('; ') : 'the fingerprint could not be checked'}`);
    err.status = 409;
    throw err;
  }
}

const isSpace = (key) => /^(space| )$/i.test(key);
const pressesSend = (key) => isSpace(key) || (/(^|\+)enter$/i.test(key) && !/shift/i.test(key));

// Press something that may send. `probe(arg)` is pace.probe in the page; `press(onInput)` does it.
// `plainEnter`: in a text box it may only make a new line, which is found out after the press.
async function sendPaced(cmd, probe, done, press, plainEnter) {
  const p = await probe();
  // 🔴 Unknown (the fingerprint probe did not answer) is said, not read as "fine".
  if (!machine) done.push('renderer not checked — whether this browser draws in software is unknown');
  const s = await pace.beforeSend(CDP, p, { explicit: cmd.idem != null, software: !!machine && fingerprint.software(machine.seen) });
  if (s.waited) done.push(`waited ${Math.round(s.waited / 1000)}s on the page before sending`);
  let pressed = false;
  let out;
  try { out = await press(() => { pressed = true; acted.add(cmd); }); } catch (e) { if (!pressed) s.undo(); throw e; }
  if (plainEnter && s.kind && p.key) {
    await human.sleep(600);
    const q = await probe().catch(() => null);
    // Same page, same field, the text still there → a new line, not a submission.
    if (q && q.page === p.page && q.longField && q.body.startsWith(p.body)) s.undo();
  }
  return out;
}
// 🔴 The raw-CDP lane opens tabs too (createTab), and it had no cap at all: every navigating
//    command that could not attach to one of the agent's tabs opened another. Under load an
//    existing tab often cannot be attached to in time, so the lane that runs precisely when
//    things are slow was the one adding a tab per command (zalman 2026-10-12: 107 tabs).
//    Keep the same exact record as the playwright lane — targets this engine created, oldest
//    first — and hold it to the same cap before opening another.
const rawOpened = [];   // targetIds, oldest first
const capRawOpened = () => require('./rawcdp').capOpened(CDP, rawOpened, MAX_AGENT_TABS);
// Does this command look at a page some input went into? A page just opened has had none.
const sees = (cmd, inputs) => !!((cmd.read || cmd.shot || inputs) && (inputs || !(cmd.goto || cmd.newtab)));

async function actViaRawCDP(cmd, tab) {
  const result = { tab, agent: cmd.agent, via: 'rawcdp' };
  const done = [];
  const raw = new RawCDP(CDP);
  try {
    // Match the page by the owner record (owners.js).
    // 🔵 If no live tab exists for this agent, a navigating command opens its own — raw CDP can
    //    now create the tab (createTab), so the fallback is a COMPLETE path, not read-only. A
    //    command with nothing to navigate to (eval/read/click alone) still needs an existing tab.
    let openedTab = false;
    try {
      await raw.attach(`${cmd.agent || ''}`);
    } catch (e) {
      if ((cmd.goto || cmd.newtab || cmd.newwindow)) {
        const old = tablife.tabsOf(CDP, cmd.agent);
        await capRawOpened();
        // 🔵 With a goto, open blank first: the identity override (identity.js) must be on the
        //    session BEFORE the first request leaves, so the goto below does the navigating.
        rawOpened.push(await raw.createTab('about:blank', { newWindow: !!cmd.newwindow }));
        done.push(cmd.newwindow ? 'newwindow' : 'newtab');
        openedTab = true;
        // 🔴 Record it. Without this the fallback opens tabs nothing can identify later
        //    (measured 2026-10-03: `wb close` closed 0 while the agent's tabs sat open).
        owners.set(CDP, rawOpened[rawOpened.length - 1], { agent: cmd.agent || '', tab: cmd.tab || 'main' });
        await closeOld(cmd.agent, old, null);
      } else {
        throw e;   // no tab and nothing opens one — the honest "run go first" error stands
      }
    }
    if (cmd.goto) {
      // 🔴 This lane opens a fresh CDP session per command and closes it after, and an override
      //    dies with its session — so here it covers this navigation's request only, not the
      //    page's later requests or the next command. Say so rather than imply otherwise.
      try {
        const id = await identity.switchTo((m, p) => raw.send(m, p), cmd.goto, CDP, null);
        if (id.mode) done.push(`as ${id.mode} (this request only — fallback lane)`);
        if (id.note) done.push(id.note);
      } catch (e) { done.push(`identity not set: ${e.message.split('\n')[0]}`); }
      try { const w = await workerua.watch(CDP); if (w) done.push(w); }
      catch (e) { done.push(`workers may still say HeadlessChrome: ${e.message}`); }
      const u = await raw.goto(cmd.goto); done.push(`goto ${cmd.goto}`); result.url = u;
    }
    // 🔴 This lane ignored `wait` entirely, so it read the page the instant the tab existed.
    //    On an SPA that is before anything has rendered: measured 2026-10-01, a fresh tab on
    //    x.com had a title at 6s and its 2522-character body at 11s — but the fallback read
    //    it at ~0s and reported 0 chars. The caller then sees "the page did not load", which
    //    is true at that instant and misleading as a conclusion.
    // 🔵 Settle on CONTENT, not on a fixed sleep: poll until the body stops growing, bounded
    //    by whatever `wait` the caller asked for. A quiet page still returns immediately.
    if (cmd.goto || cmd.newtab || cmd.newwindow) {
      const budget = Math.min(Number(cmd.wait) > 0 ? Number(cmd.wait) : 3000, 30000);
      const deadline = Date.now() + budget;
      let last = -1; let stable = 0;
      while (Date.now() < deadline) {
        await new Promise((r) => { setTimeout(r, 700); });
        const len = await raw.evaluate('document.body ? document.body.innerText.length : 0')
          .catch(() => -1);
        if (len > 0 && len === last) { stable += 1; if (stable >= 2) break; } else { stable = 0; }
        last = len;
      }
    }
    // 🔴 Same stop rule as the main lane (challenge.js): a page wanting a person halts input.
    const rawSnap = () => Promise.race([
      raw.evaluate(challenge.SNAPSHOT_EXPR),
      new Promise((res) => { setTimeout(() => res(null), 3000); }),
    ]).catch(() => null);
    const rawChallenge = async (after) => {
      if (after) {
        // Let a submit start loading what it leads to, then wait for that page (as the
        // playwright lane's waitForLoadState does), up to 8s.
        await human.sleep(600);
        for (let t = 0; t < 16; t += 1) {
          const st = await raw.evaluate('document.readyState').catch(() => 'loading');
          if (st !== 'loading') break;
          await human.sleep(500);
        }
      }
      return challenge.check(rawSnap, (n) => done.push(n));
    };
    const rawInputs = !!(cmd.click || cmd.type || cmd.press || cmd.upload);
    let rawHalted = (rawInputs || cmd.goto || cmd.eval) ? await rawChallenge() : null;
    const rawHalt = (c) => { result.reconnect = true; result.challenge = c; done.push(challenge.HANDOVER); };
    if (rawHalted && !rawInputs && !cmd.eval) {
      result.challenge = { ...rawHalted, stopped: false };
      done.push(`note: ${rawHalted.reason} — clicking or typing here would stop for a person`);
      rawHalted = null;
    }
    if (rawHalted) rawHalt(rawHalted);
    if (rawInputs && !rawHalted) await raw.ensureVisible();
    // idem (see `acted`): marked right before the first event — a click whose selector does not
    // resolve has pressed nothing.
    const rawKey = `raw:${raw.target && raw.target.id}`;
    if ((cmd.goto || rawInputs) && !rawHalted) await checkMachine(() => raw.evaluate(`(${fingerprint.probe})()`), done, rawInputs);
    if (cmd.click && !rawHalted) {
      await pace.gap(rawKey);
      const n = await sendPaced(cmd, () => raw.probe(cmd.click, pace.probe), done, (hit) => raw.click(cmd.click, hit));
      pace.done(rawKey);
      done.push(`click ${cmd.click}`); if (n) done.push(n);
    }
    if (cmd.upload && !rawHalted) {
      result.upload = await upload.put({
        send: (m, q) => raw.send(m, q), cdpBase: CDP, ...cmd.upload, beforeEach: () => pace.gap(rawKey), onInput: () => acted.add(cmd),
      });
      done.push(`upload -> ${cmd.upload.selector}`);
    }
    if (cmd.type && !rawHalted) {
      await pace.gap(rawKey);
      const t = typeof cmd.type === 'object' ? cmd.type : { text: cmd.type };
      const n = await raw.type(t.selector, t.text, () => acted.add(cmd));
      pace.done(rawKey);
      if (n) done.push(n);
      done.push(t.selector ? `type -> ${t.selector}` : 'type');
    }
    if (cmd.press && !rawHalted) {
      await pace.gap(rawKey);
      const hit = async (on) => { on(); await raw.press(cmd.press); };
      if (pressesSend(cmd.press)) await sendPaced(cmd, async () => pace.onKey(await raw.probe(null, pace.probe), isSpace(cmd.press)), done, hit, /^enter$/i.test(cmd.press));
      else await hit(() => acted.add(cmd));
      pace.done(rawKey);
      done.push(`press ${cmd.press}`);
    }
    if (rawInputs && !rawHalted) { rawHalted = await rawChallenge(true); if (rawHalted) rawHalt(rawHalted); }
    // eval can click and submit as well as any input step, so it stops with them.
    if (cmd.eval && rawHalted) done.push('eval not run — the page needs a person');
    if (cmd.eval && !rawHalted) {
      acted.add(cmd);
      result.result = await secretfield.guarded(() => raw.evaluate(secretfield.VALUES), () => raw.evaluate(cmd.eval));
      done.push('eval');
      rawHalted = await rawChallenge(true);          // it may have pressed a submit
      if (rawHalted) rawHalt(rawHalted);
    }
    if (cmd.collect) {
      // 🔴 The fallback used to IGNORE this key: it answered 200 with `done:["newtab"]` and
      //    no collect block, so `wb` printed "0 posts" and a user spent 20 minutes hunting a
      //    collector bug (reported 2026-09-28). A command we cannot run must fail loudly;
      //    one we CAN run should just run. Collecting only needs evaluate, which raw CDP has,
      //    so it runs here too — the fallback stays a complete path.
      const col = require('./collect');
      const pageState = await raw.evaluate(`(() => ({ url: location.href, title: document.title,
        bodyLen: document.body ? document.body.innerText.length : 0 }))()`).catch(
        (e) => ({ failed: e.message.split('\n')[0] }));
      const plat = pageState && pageState.url ? col.platformFor(pageState.url) : null;
      if (!pageState || pageState.failed || !pageState.title && (pageState.bodyLen || 0) < 40) {
        result.collect = {
          error: 'the page did not load, so there was nothing to collect — this is not a '
            + `collector failure (url ${pageState && pageState.url}, title `
            + `${JSON.stringify(pageState && pageState.title)}, ${pageState && pageState.bodyLen} chars)`,
          hint: 'Try `wb go https://example.com` — if that is blank too, the browser itself is '
            + 'the problem, not the site. The engine is already on the raw-CDP fallback here, '
            + 'so playwright is down: restart the engine, then Chrome if that does not help '
            + '(ask the user first — it may be their window).',
        };
      } else if (!plat) {
        result.collect = { error: `no collector for ${pageState.url} — supported: `
          + Object.keys(col.PLATFORMS).join(', ') };
      } else {
        const want = Number(cmd.count) > 0 ? Number(cmd.count) : 50;
        let days = Number(cmd.days) > 0 ? Number(cmd.days) : null;
        let daysIgnored = null;
        if (days && plat.noDates) { daysIgnored = days; days = null; }
        const seen = new Set(); const rows = [];
        let stalled = 0; let lastH = 0;
        for (let i = 0; i < 120 && rows.length < want; i += 1) {
          const batch = await raw.evaluate(plat.extract).catch(() => []);
          col.mergeRows(seen, rows, batch || [], plat.shape, days);
          if (rows.length >= want) break;
          const pos = await raw.evaluate(col.SCROLL_STEP).catch(() => null);
          if (!pos || pos.h === lastH) stalled += 1; else stalled = 0;
          lastH = pos ? pos.h : lastH;
          if (stalled >= 3) break;
          await new Promise((r) => setTimeout(r, 900));
        }
        const trimmed = rows.slice(0, want);
        const payload = { source: pageState.url, platform: plat.name,
          collectedAt: new Date().toISOString(), requested: want, withinDays: days,
          count: trimmed.length, posts: trimmed };
        const outPath = typeof cmd.out === 'string' && cmd.out ? cmd.out
          : require('path').join(require('os').tmpdir(), `wbcollect-${plat.name}-${Date.now()}.json`);
        try {
          const outDir = require('path').dirname(outPath);
          if (outDir && outDir !== '.') require('fs').mkdirSync(outDir, { recursive: true });
          require('fs').writeFileSync(outPath, JSON.stringify(payload, null, 2));
          result.collect = { file: outPath, count: trimmed.length, platform: plat.name,
            source: payload.source,
            preview: trimmed.slice(0, 3).map((p) => ({ at: p.at, likes: p.likes,
              text: (p.text || p.title || '').slice(0, 70) })) };
          if (trimmed.length < want) {
            result.collect.note = `Asked for ${want}, found ${trimmed.length}`
              + (days ? ` within ${days} days` : '') + ' — the page ran out.';
          }
          if (daysIgnored) {
            result.collect.daysIgnored = `--days ${daysIgnored} was NOT applied: ${plat.name} `
              + 'pages carry no post dates, so nothing could be filtered by age.';
          }
        } catch (e) {
          result.collect = { error: `collected ${trimmed.length} posts but could not write `
            + `${outPath}: ${e.message}` };
        }
      }
      done.push(`collect (${(result.collect && result.collect.count) || 0})`);
    }
    if (sees(cmd, rawInputs)) result.sinceInputMs = pace.since(rawKey);
    if (cmd.read || cmd.goto || cmd.click) {
      // A minimal read: title/url/text and a few links/buttons — not the full summarize
      // (that walks the DOM via playwright helpers). Enough to see where you are.
      result.page = await raw.evaluate(`(function(){
        var txt=(document.body?document.body.innerText:'').slice(0,4000);
        var links=[].slice.call(document.querySelectorAll('a[href]')).slice(0,20)
          .map(function(a){return {text:(a.innerText||'').trim().slice(0,60),href:a.href}}).filter(function(x){return x.text});
        var buttons=[].slice.call(document.querySelectorAll('button,[role=button],input[type=submit]')).slice(0,15)
          .map(function(b){return (b.innerText||(/^(button|submit|reset)$/i.test(b.type||'')?b.value:'')||'').trim().slice(0,40)}).filter(Boolean);
        return {url:location.href,title:document.title,text:txt,links:links,buttons:buttons};
      })()`);
      if (!result.reconnect) result.media = await mediawatch.look((js) => raw.evaluate(js));
    }
    if (cmd.shot) { result.screenshot_b64 = await raw.screenshot(!!cmd.fullPage); done.push('shot'); }
    // 🔴 Refuse what this lane cannot do, instead of answering 200 as though it did.
    //    `collect` used to fall straight through here: the reply came back with
    //    done:["newtab"], no collect block, and `wb` printed "0 posts" — a command silently
    //    not run, reported as success. Measured 2026-09-28 (a user lost 20 minutes to it).
    //    KNOWN_KEYS only proves a key is spelled right; this proves it was HANDLED.
    //    🔵 Keys that carry options rather than actions are not commands — listing them as
    //    unsupported would be its own lie.
    {
      const OPTIONS = new Set(['tab', 'account', 'agent', 'selector', 'wait', 'limit', 'filter',
        'fullPage', 'noAutologin', 'scope', 'count', 'days', 'out', 'maxFrames', 'idem']);
      const HANDLED = new Set(['goto', 'newtab', 'newwindow', 'click', 'type', 'press', 'eval',
        'read', 'shot', 'collect', 'upload']);
      const unhandled = Object.keys(cmd || {})
        .filter((k) => cmd[k] !== undefined && cmd[k] !== false)
        .filter((k) => !OPTIONS.has(k) && !HANDLED.has(k));
      if (unhandled.length) {
        result.unsupportedOnFallback = `${unhandled.map((k) => `"${k}"`).join(', ')} `
          + `${unhandled.length > 1 ? 'are' : 'is'} not available while the engine is on the `
          + 'raw-CDP fallback (playwright is down), so it was NOT run. Restart the engine '
          + '(`wb down; wb up`); if that does not restore playwright, only a Chrome restart '
          + 'clears a utility-world buildup — ask the user first, it may be their window.';
      }
    }
    result.done = done;
    // 🔵 Tell the caller they are on the fallback lane, so a person knows why some things
    //    (rich click, newtab) are limited and that a Chrome restart returns the full engine.
    result.note = 'playwright connection is down; served over raw CDP. Restart Chrome to restore full features.';
    return result;
  } finally {
    raw.close();
  }
}

// Fill a login form on `page` for `origin` using the stored `entry`. Shared by the explicit
// /cred/login endpoint AND the automatic autofill below, so "how a login is filled" lives in
// ONE place. 🔴 The secret goes value->field over CDP and is never returned. Field detection
// REFUSES rather than guess (loginfields.choose throws). Submit is gated: confirmed once per
// site, then remembered. Returns a plain result object; the caller shapes the HTTP reply.
async function fillLogin(page, origin, entry, { confirmSubmit = false, onInput } = {}) {
  const candidates = await page.evaluate(() => {
    const out = []; let n = 0;
    const push = (el, tag) => {
      const r = el.getBoundingClientRect();
      const visible = !!(r.width && r.height) && el.offsetParent !== null && !el.disabled;
      out.push({
        ref: 'f' + (n++), tag, type: (el.type || '').toLowerCase(),
        name: (el.name || '').toLowerCase(), id: (el.id || '').toLowerCase(),
        autocomplete: (el.getAttribute('autocomplete') || '').toLowerCase(),
        placeholder: (el.placeholder || '').toLowerCase(),
        ariaLabel: (el.getAttribute('aria-label') || '').toLowerCase(),
        text: (el.innerText || (/^(button|submit|reset)$/i.test(el.type || '') ? el.value : '') || '').slice(0, 40),
        visible,
      });
      el.setAttribute('data-wb-ref', out[out.length - 1].ref);
    };
    document.querySelectorAll('input').forEach((el) => push(el, 'input'));
    document.querySelectorAll('button,[role=button],input[type=submit]').forEach((el) => push(el, 'button'));
    return out;
  });
  let picked;
  try {
    picked = loginfields.choose(candidates);
  } catch (e) {
    credaudit.append(CRED_AUDIT_FILE, {
      ts: new Date().toISOString(), action: 'refused', origin, note: e.message,
    });
    return { error: e.message, status: 422 };
  }
  const typeNotes = [];                            // maxlength cut / reformatted — said, not dropped
  const typeInto = async (ref, value) => {
    if (!ref) return;
    const n = await humanType(page, page.locator(`[data-wb-ref="${ref}"]`).first(), value, onInput);
    if (n) typeNotes.push(n);
  };
  if (picked.username && entry.username) await typeInto(picked.username, entry.username);
  await typeInto(picked.password, entry.password);
  credaudit.append(CRED_AUDIT_FILE, {
    ts: new Date().toISOString(), action: 'autologin', origin, user: entry.username, field: 'password',
  });
  const remembered = credSubmitPolicy.get(origin);
  const shouldSubmit = remembered === 'always' || (remembered === undefined && confirmSubmit === true);
  if (confirmSubmit === true && remembered === undefined) credSubmitPolicy.set(origin, 'always');
  let submitted = false;
  let submitError;
  if (shouldSubmit && picked.submit) {
    // 🔴 Only claim (and audit) a submit that happened. A swallowed click failure used to be
    //    recorded as submitted — a success report for a click that never landed.
    try {
      await humanClick(page, page.locator(`[data-wb-ref="${picked.submit}"]`).first(), undefined, onInput);
      submitted = true;
      credaudit.append(CRED_AUDIT_FILE, { ts: new Date().toISOString(), action: 'submit', origin });
    } catch (e) {
      submitError = `submit not clicked: ${e.message.split('\n')[0]}`;
      credaudit.append(CRED_AUDIT_FILE, { ts: new Date().toISOString(), action: 'submit-failed', origin, note: submitError });
    }
  }
  return { ok: true, filled: true, submitted, submitError, needsConfirm: !shouldSubmit && !!picked.submit, ...(typeNotes.length ? { notes: typeNotes } : {}) };
}

// Automatically fill a login the moment an agent's own page shows a login form for a site whose
// credential is stored — this is the "you don't call wb login, it just happens" behaviour
// (requested 2026-09-06). 🔵 It runs ONLY when: the vault is unlocked, a credential exists for
// this exact origin, a visible password field is present (i.e. you are NOT already logged in),
// and the caller did not opt out. Otherwise it does nothing and says nothing — no guessing, no
// side effects on a page that did not ask for it. The secret is never seen by the AI.
// 🔵 Scoped access (pure, unit-tested). Decide whether auto-fill is allowed on `origin` given a
//    task's declared `scope`. No scope (undefined/null/empty) → allowed (unrestricted, the prior
//    behaviour). A scope is a list of allowed origins; an entry matches either exactly, or as a
//    parent that the origin is a subdomain of (so "https://example.com" covers
//    "https://app.example.com"). Anything not matched is refused. Comparison is on the parsed
//    origin, never a substring — "https://evil-github.com" must not match "https://github.com".
function originInScope(origin, scope) {
  if (!scope || (Array.isArray(scope) && scope.length === 0)) return true;   // unrestricted
  const list = Array.isArray(scope) ? scope : [scope];
  let host;
  try { host = new URL(origin).host; } catch { return false; }
  for (const s of list) {
    let allowHost, allowOrigin;
    try { const u = new URL(s); allowOrigin = u.origin; allowHost = u.host; }
    catch { continue; }                            // a malformed scope entry matches nothing
    if (origin === allowOrigin) return true;                       // exact origin match
    if (host === allowHost) return true;                           // same host (scheme aside)
    if (host.endsWith('.' + allowHost)) return true;               // subdomain of an allowed host
  }
  return false;
}

// 🔴 idem: commands that may have changed something on the site — marked just before the
//    first click, keystroke or eval is sent (after the target was found and the tab is
//    visible), so a failure before that frees the key and one after it does not.
const acted = new WeakSet();
const autologinTried = new Map();                 // `${origin}${path}` -> { at, path } of the last submit there
// One slot per page, not per origin: a failed login that bounces between /login and /signin
// would otherwise overwrite the slot each time and be filled forever.
const AUTOLOGIN_COOLDOWN_MS = 30 * 60 * 1000;
async function maybeAutofillLogin(page, cmd, summary) {
  if (cmd && cmd.noAutologin) return null;         // explicit opt-out
  if (!credPassphrase) return null;                // vault locked → nothing to autofill with
  // A login form is present only if a visible password field is in the summary.
  const hasPasswordField = summary && Array.isArray(summary.inputs)
    && summary.inputs.some((f) => (f.type || '').toLowerCase() === 'password');
  if (!hasPasswordField) return null;              // already logged in, or not a login page
  let origin;
  try { origin = new URL(summary.url || '').origin; } catch { return null; }
  // 🔵 Scoped access: a task may declare which origins it is allowed to auto-fill on
  //    (cmd.scope = ["https://github.com", ...]). Outside that list we DO NOT fill, even when a
  //    credential is stored — so a run that wanders onto some other login page never spends the
  //    vault there. This shrinks the credential's exposure to exactly the task's own sites. No
  //    scope given → unrestricted (the prior behaviour), so it is opt-in and reversible.
  if (!originInScope(origin, cmd && cmd.scope)) return { origin, skipped: 'out-of-scope' };
  let entry;
  try {
    entry = vault.loadPayload(CRED_VAULT_FILE, credPassphrase).sites[origin];
  } catch { return null; }
  if (!entry) return null;                          // no credential for this site — leave it
  // 🔴 Once per origin per AUTOLOGIN_COOLDOWN. A login form that is back after an automatic
  //    login means the login is not taking (expired, a challenge, wrong password); filling it
  //    again and again is how accounts get locked. Hand over to a person instead.
  // Same origin AND same page: a password prompt elsewhere on the site (re-enter your
  // password, change password) is not the login coming back.
  let where = '';
  try { where = new URL(summary.url).pathname; } catch { /* origin parsed above, so unlikely */ }
  const last = autologinTried.get(`${origin}${where}`);
  if (last && last.path === where && Date.now() - last.at < AUTOLOGIN_COOLDOWN_MS) {
    return { origin, again: `the login form is back on ${origin}${where} after an automatic login ${Math.round((Date.now() - last.at) / 60000)} min ago — not filling it again; a person has to sign in` };
  }
  // Submit stays gated by the same per-site policy; first time waits for an explicit confirm.
  // 🔴 A fill that failed (fields refused, a 422 from the typing check) is reported, not
  //    swallowed — and only a submit that happened starts the cooldown, so a form filled but
  //    left for confirmation is not later mistaken for "the login did not take".
  const r = await fillLogin(page, origin, entry, { confirmSubmit: false, onInput: () => acted.add(cmd) }).catch((e) => ({ error: e.message.split('\n')[0] }));
  if (r.error) return { origin, error: `automatic login not done: ${r.error}` };
  if (r.submitted) autologinTried.set(`${origin}${where}`, { at: Date.now(), path: where });
  return { origin, submitted: r.submitted, submitError: r.submitError, needsConfirm: r.needsConfirm, notes: r.notes };
}

const forgetTabs = (agent, except) => { for (const k of [...tabs.keys()]) if (k.startsWith(`${agent || ''}::`) && k !== except) tabs.delete(k); };
// After this agent opened a tab: what it had before goes. 🔴 The new tab is fine either way, so a
// close that fails is said in the log and left to the sweep — it does not fail the command.
async function closeOld(agent, ids, key) {
  try { if (await tablife.shut(CDP, agent, ids)) forgetTabs(agent, key); } catch (e) {
    console.error(`[tabs] old tab(s) of '${agent || ''}' not closed: ${e.message.split('\n')[0]}`);
  }
}
// What to say about closing. Never throws: what came before it was already done.
async function finishTabs(agent, how) {
  try {
    // ponytail: 2s, though a popup's record can take up to OWNER_ID_MS on a choking host — such a
    //    popup outlives this close until the idle sweep. adoptions is not per agent, so waiting longer
    //    would stall every agent's close on anyone's popup.
    await Promise.race([Promise.allSettled([...adoptions]), new Promise((r) => { setTimeout(r, 2000); })]);
    const n = await tablife.finish(CDP, agent, how === 'kept');
    if (n === null) return { notClosed: 'the tab was left open: another command of yours is running in it' };
    forgetTabs(agent);
    return { did: `closed ${n} tab(s)` };
  } catch (e) { return { notClosed: `the tab could not be closed (${e.message.split('\n')[0]}) — it goes once it sits unused` }; }
}

// A person asked for this tab to stay (`--keep "what they said"`): recorded with their words.
async function keepTab(cmd, tab, out) {
  const recs = Object.entries(owners.load(CDP)).filter(([, r]) => r.agent === (cmd.agent || '') && r.tab === tab);
  for (const [id, r] of recs) owners.set(CDP, id, { ...r, keep: cmd.keep, keptAt: Date.now() });
  if (recs.length) out.kept = `${cmd.keep} (for ${tablife.KEEP_MS / 60000} min, then it closes once unused)`;
  else out.notKept = 'this tab is not on record, so it was not marked to stay open';
}

// Every command, either lane: note that the agent is at work, and close its tab when it says it is done.
async function perform(cmd) {
  const agent = (cmd || {}).agent; const tab = (cmd || {}).tab || 'main';
  if (cmd && cmd.keep != null && (typeof cmd.keep !== 'string' || cmd.keep.trim().length < 2 || cmd.close)) {
    throw Object.assign(new Error('keep needs what the user said when they asked for the tab to stay open, and cannot go with close'), { status: 400 });
  }
  await tablife.begin(agent, tab);
  let out = null;
  try { out = await act(cmd); } finally { tablife.end(agent, tab, cmd || {}, out); }
  // 🔴 Not when the page wants a person, or a part failed: closing would throw away what to look at.
  if (cmd.keep) await keepTab(cmd, tab, out);
  if (cmd.close) {
    const keep = out.reconnect || (out.autologin && out.autologin.needsConfirm) || out.evalError || out.readError || out.shotError || out.unsupportedOnFallback;
    if (keep) out.notClosed = 'the tab was left open: this command did not finish cleanly';
    else {
      const f = await finishTabs(agent, cmd.close);
      if (f.did) out.done = [...(out.done || []), f.did]; else out.notClosed = f.notClosed;
    }
  }
  return out;
}

async function act(cmd) {
  const unknown = Object.keys(cmd || {}).filter((k) => !KNOWN_KEYS.has(k));
  if (unknown.length) {
    const err = new Error(
      `unknown ${unknown.length > 1 ? 'keys' : 'key'}: ${unknown.map((k) => `"${k}"`).join(', ')}. `
      + 'Verbs go in as keys, not as a value — {"read":true}, not {"action":"read"}. '
      + `Known keys: ${[...KNOWN_KEYS].join(', ')}.`);
    err.status = 400;
    throw err;
  }
  if (cmd.eval) evalguard.refuse(cmd.eval);         // before anything in the command runs, on either lane
  if (cmd.goto) {
    const why = pace.directWrite(cmd.goto);
    if (why) throw Object.assign(new Error(why), { status: 400 });
  }
  if (cmd.upload && (typeof cmd.upload.selector !== 'string' || !Array.isArray(cmd.upload.files))) {
    const err = new Error('upload: expected {"selector": "input[type=file]", "files": ["/absolute/path"]}');
    err.status = 400;
    throw err;
  }
  // 🔴 Human-paced typing is mandatory (0.34.0). Refuse the old fast / fixed-delay modes
  //    before anything runs — on either lane — rather than quietly downgrade them, and
  //    before a goto or click in the same command has already acted.
  if (cmd.type && typeof cmd.type === 'object' && (cmd.type.fast || cmd.type.delay != null)) {
    const err = new Error(`type: ${cmd.type.fast ? '--fast' : 'delay'} is no longer available — every keystroke `
      + 'is human-paced (held 45–110ms, spaced 35–145ms, with pauses). Send the same command without it.');
    err.status = 400;
    throw err;
  }
  // 🔴 `video` with an explicit URL needs no browser at all — it runs yt-dlp and ffmpeg on
  //    that URL. Routing it through getTab made it fail with "no tab stamped for this agent"
  //    (measured 2026-09-27) whenever playwright was down, which is exactly when a person
  //    most wants a path that does not depend on playwright. Serve it before the tab lookup.
  //    🔵 Bare `wb video` (no URL) still needs the tab — it has to ask the page where it is.
  if (typeof cmd.video === 'string' && /^https?:/.test(cmd.video)) {
    try {
      return { ok: true, did: ['video'], video: await mediawatch.get(cmd.video, { maxFrames: cmd.maxFrames, whisperModel: cmd.whisper, transcribe: !cmd.noTranscript }) };
    } catch (e) {
      return { ok: true, did: ['video'], video: { error: e.message, pageUrl: cmd.video } };
    }
  }
  const tab = cmd.tab || 'main';
  // 🔴 Emergency lane. If playwright's connectOverCDP has gone half-dead (reconnectFailed,
  //    set by connect() after its one reconnect could not recover), do NOT call getTab —
  //    it would call connect() and hang again. Instead drive the page over a fresh raw-CDP
  //    websocket, which stays responsive when playwright's does not (measured 2026-09-04,
  //    zalman). This is the thin fallback: goto/eval/shot/press/read map 1:1; click is
  //    best-effort by coordinate.
  // 🔴 newtab/newwindow USED to be excluded here on the grounds that they "need playwright".
  //    That stopped being true in v0.18.0, when raw CDP gained createTab (Target.createTarget
  //    on the browser-scoped socket) — but this condition was never updated. The result was a
  //    trap with no way out: once playwright was down, the fallback refused to work for an
  //    agent with no live tab ("no tab stamped for X"), and the one command that would have
  //    created a tab was routed to the playwright path that was down. Measured 2026-10-01
  //    with playwright 1.63.0 against Chrome 154: connectOverCDP timed out at 120s while raw
  //    CDP opened a tab and rendered x.com in 6s. The browser was fine; the only road out
  //    was closed. Let the fallback do what it is actually capable of.
  // 🔵 Before dropping to the raw-CDP fallback, try to climb out of it: if playwright has
  //    recovered (intermittent connection), reconnect and rejoin the normal path. Runs only
  //    while reconnectFailed is set, so the healthy path never pays for it. (idifference 2026-09-06)
  if (reconnectFailed) { await tryRecoverFromFallback(); }
  if (reconnectFailed) {
    return actViaRawCDP(cmd, tab);
  }
  // If account is given explicitly use it, otherwise look the URL up in the mapping.
  const explicit = !!cmd.account;
  const acct = cmd.account || (cmd.goto ? accountForUrl(cmd.goto) : null);
  // 🔴 Do NOT call getTab when newtab/newwindow is set — those open their own page, and
  //    getTab would open ANOTHER one first (for an unknown tab name it creates a page),
  //    leaving an orphan about:blank behind on every call. Measured 2026-09-04: {newtab,
  //    goto} added TWO tabs per call, one of them a mark-less blank the reaper could not
  //    see, which is how a session reached 30+ open tabs. Let the block below make the page.
  // 🔴 A command that opens a page (goto) may create the tab; one that does not (eval/read/
  //    click/press/type alone) must NOT — otherwise it runs on a freshly-opened about:blank and
  //    returns nothing, silently (idifference 2026-09-05). So require the tab to already exist
  //    unless this command navigates.
  const opensPage = !!cmd.goto;
  let page;
  try {
    page = (cmd.newtab || cmd.newwindow)
      ? null
      : await getTab(tab, acct, explicit, cmd.agent, !opensPage);
  } catch (e) {
    // 🔴 getTab discovered mid-lookup that playwright is unusable (a half-dead socket that a
    //    fresh connect could not revive) and threw the fallback sentinel rather than dereference
    //    a null browser. Reroute this request to the raw-CDP fallback — unless it needs a real
    //    playwright page (newtab/newwindow), which the fallback cannot make. (idifference 2026-09-06)
    if (e && e.needsFallback && !cmd.newtab && !cmd.newwindow) return actViaRawCDP(cmd, tab);
    throw e;
  }
  const done = [];
  // 🔴 Declare `result` HERE, before any handler runs — not at the end where the reply is
  //    assembled. Handlers that report structured output (collect, video, googleLogin) write
  //    `result.<x>` as they go, and those blocks sit hundreds of lines ABOVE the old
  //    declaration. `const` has a temporal dead zone, so every one of them threw
  //    "Cannot access 'result' before initialization" — a 500 on the whole request.
  //    Measured 2026-10-01: collect, video (page form) and google-login were ALL dead on the
  //    main path while `read` passed, which is why it looked like "the engine is hung" rather
  //    than "three features throw". The fallback path never had this (its `result` is on the
  //    first line), so the same code worked there — that is what made it look site-specific.
  const result = {};

  if (cmd.newtab) {
    const c = await pickContext(acct, explicit);
    const old = tablife.tabsOf(CDP, cmd.agent);
    // 🔴 Reap before opening — newtab bypasses getTab, so without this it is the main way
    //    tabs pile up (every {newtab:true} adds one, none are ever removed). The page we
    //    are about to create has no mark yet, so the reaper cannot touch it.
    await reapAgentTabs(c, cmd.agent);
    page = recordOpened(await c.newPage());
    await recordOwner(page, cmd.agent, tab);
    await closeOld(cmd.agent, old, null);
    // Same key shape as getTab — see the note there on why the account is not part of it.
    tabs.set(`${cmd.agent || ''}::${tab}`, page);
    done.push('newtab');
  }
  if (cmd.newwindow) {
    // Like newtab, but the tab opens in its own OS window — same Chrome, same CDP, so
    // control is unchanged; only the layout differs, letting one agent watch two tabs
    // side by side. newPage() always makes a tab in the current window; only CDP's
    // Target.createTarget({newWindow:true}) splits it off. We wait on the context's
    // 'page' event to adopt the playwright Page it produces, so the rest of the tab
    // machinery is unchanged.
    const c = await pickContext(acct, explicit);
    const old = tablife.tabsOf(CDP, cmd.agent);
    const anchor = c.pages().find((p) => !p.isClosed()) || await c.newPage();
    const cdp = await c.newCDPSession(anchor);
    const appeared = c.waitForEvent('page', { timeout: 5000 }).catch(() => null);
    await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    await cdp.detach().catch(() => {});
    const opened = await appeared;
    if (!opened) throw new Error('newwindow: opened a window but could not attach to it');
    page = recordOpened(opened);
    await recordOwner(page, cmd.agent, tab);
    await closeOld(cmd.agent, old, null);
    tabs.set(`${cmd.agent || ''}::${tab}`, page);
    done.push('newwindow');
  }
  // Holds a >=400 status from the goto below until `result` exists (declared later). See the
  // note at the assignment — reading result.httpStatus inline was a TDZ crash.
  let gotoHttpStatus;
  if (cmd.goto) {
    // 🔴 A goto timeout does not mean the page failed to load. Heavy SPAs keep requests
    //    in flight long past the point where the page is usable, and Playwright rejects
    //    on the clock even though the document is there and interactive.
    //    Measured 2026-08-25: x.com/compose/post timed out at 30s every time, while
    //    navigating via location.href and waiting landed on a complete, working page —
    //    so the command reported failure for something that had actually worked.
    //    Rejecting here also threw away the rest of the command (click, type, read).
    //
    //    So: on timeout, ask the page where it actually is. If it reached the target
    //    origin and the document is parsed, carry on and say the wait was cut short.
    //    Any other failure — DNS, refused, cert — still throws, because those really
    //    did fail and pretending otherwise would be the silent success we avoid.
    // 🔵 Decide what the tab presents as BEFORE the request leaves (identity.js): a phone on
    //    m.* hosts, plain Chrome (never HeadlessChrome) on a headless browser.
    // 🔴 Failing to set it never blocks the goto (a plain desktop goto does not need it), but
    //    it is reported — a tab that should have been a phone and is not must be visible.
    try {
      const id = await identity.apply(page, cmd.goto, CDP);
      if (id.mode) done.push(`as ${id.mode}`);
      if (id.note) done.push(id.note);
    } catch (e) { done.push(`identity not set: ${e.message.split('\n')[0]}`); }
    // 🔵 The page's override does not reach its service/shared workers (workerua.js).
    try { const w = await workerua.watch(CDP); if (w) done.push(w); }
    catch (e) { done.push(`workers may still say HeadlessChrome: ${e.message}`); }
    try {
      const resp = await page.goto(cmd.goto, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // 🔵 Surface the HTTP status. Suggested 2026-09-04 (idifference): a goto to a page
      //    that 404s still "succeeds" — the tab loads the server's 404 body — and the caller
      //    has no way to see it without opening the console. We do NOT throw on a 4xx/5xx
      //    (visiting an error page on purpose is legitimate), but we report it so "a 200
      //    pretending to be a 404" is visible. `null` means a same-document navigation with
      //    no response object, which is normal.
      // 🔴 `result` is not declared until later in this function, so stash the status in a
      //    local now and attach it after `result` exists. Reading result.httpStatus here was a
      //    TDZ crash ("Cannot access 'result' before initialization") that only fired when a
      //    real HTTP response came back — external https had one, local same-document navs did
      //    not, so it looked URL-specific. Reported 2026-09-05 (idifference).
      if (resp) { const s = resp.status(); if (s >= 400) gotoHttpStatus = s; }
      // 🔴 goto can RESOLVE (no error, no timeout) and still leave the tab on about:blank —
      //    playwright reports the navigation as done while the page never actually left.
      //    Reported 2026-09-04: `goto http://<ip>:3100/ko/home` returned success every time
      //    but `location.href` stayed about:blank, and it took 20 minutes to find because
      //    nothing failed. A goto that lands nowhere is the silent success this tool must
      //    not produce — so check where we actually are and throw if it is not the target.
      // 🔵 Mid-redirect the page has no context to ask; playwright still knows its address.
      const where = await page.evaluate(() => location.href).catch(() => page.url());
      // 🔵 A server that answered and sent us on (http → https, a login on another host) is an
      //    arrival: comparing origins alone failed `goto http://naver.com` (2026-12-01).
      const arrived = (resp && /^https?:/.test(where)) || (where && where !== 'about:blank' && (() => {
        try { return new URL(where).origin === new URL(cmd.goto).origin; } catch { return false; }
      })());
      if (!arrived) {
        const err = new Error(
          `goto reported success but the tab is at ${where || 'an unknown url'}, not ${cmd.goto}. `
          + 'The navigation resolved without leaving the page (seen with http / IP-literal / '
          + 'non-standard-port targets). This is not a silent success — the page did not load.');
        err.status = 502;
        throw err;
      }
      done.push(`goto ${cmd.goto}`);
    } catch (e) {
      if (!/Timeout .* exceeded/i.test(e.message || '')) throw e;
      // 🔴 Ask whether the page WORKS, not what phase it says it is in. `readyState`
      //    is about bytes still arriving, not about whether you can use what arrived:
      //    measured 2026-08-31 on a response that streams its body and stops — the
      //    document reads `loading` forever, and a button appended to it still gets
      //    created, clicked and fires its handler. Gating on `readyState !== 'loading'`
      //    rejected pages that were fully operable.
      //    The 3s race matters for the opposite case: when nothing at all came back,
      //    `evaluate` never resolves, `landed` stays null, and we rethrow — correctly.
      const landed = await Promise.race([
        page.evaluate(() => ({
          href: location.href,
          ready: document.readyState,
          usable: !!(document.body && document.body.childElementCount > 0),
        })),
        new Promise((res) => { setTimeout(() => res(null), 3000); }),
      ]).catch(() => null);
      const sameOrigin = landed && (() => {
        try { return new URL(landed.href).origin === new URL(cmd.goto).origin; } catch { return false; }
      })();
      if (sameOrigin && landed.usable) {
        done.push(`goto ${cmd.goto} (still loading after 30s; page is usable)`);
      } else {
        throw e;
      }
    }
    // 🔵 A person moves and scrolls before acting; a bot clicks the instant the DOM exists.
    //    Failure here never fails the goto — the page loaded — but it is reported, not hidden.
    {
      try {
        const y0 = await page.evaluate(() => scrollY);
        await human.warmUp(page, await viewportOf(page), pageMouse(page));
        // 🔴 The wheel back is relative; a scroll clipped at the page end (or a smooth-scroll
        //    page) would not land where it started. Put it back exactly, so read/shot see
        //    what they saw before warm-up existed.
        await page.evaluate((y) => { if (scrollY !== y) scrollTo({ top: y, behavior: 'instant' }); }, y0);
        done.push('warm-up');
      }
      catch (e) { done.push(`warm-up skipped: ${e.message.split('\n')[0]}`); }
    }
  }
  // 🔴 A page that wants a person (captcha, a second factor, a block notice — challenge.js)
  //    stops every input step below, on this command and on every later one while it is
  //    still up: checked before input and again after it. The reply carries reconnect:true and
  //    the reason; the person finishes it by hand. Never solved by a program, never retried.
  const snapPage = () => Promise.race([
    page.evaluate(challenge.SNAPSHOT_EXPR),
    new Promise((res) => { setTimeout(() => res(null), 3000); }),
  ]).catch(() => null);
  // After input: a submit may be loading the next page — wait for it before looking, or the
  // check reads the old page (or a destroyed one) and passes it.
  const checkChallenge = async (after) => {
    if (after) {
      await human.sleep(600);
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    }
    return challenge.check(snapPage, (n) => done.push(n));
  };
  const halt = (c) => { result.reconnect = true; result.challenge = c; done.push(challenge.HANDOVER); };
  const inputs = !!(cmd.googleLogin || cmd.click || cmd.type || cmd.press || cmd.upload);
  let halted = (inputs || cmd.goto || cmd.eval) ? await checkChallenge() : null;
  // A `go` that only reads has nothing to stop: say what is on the page and carry on. Input
  // on a later command is checked again and stops then.
  if (halted && !inputs && !cmd.eval) {
    result.challenge = { ...halted, stopped: false };
    done.push(`note: ${halted.reason} — clicking or typing here would stop for a person`);
    halted = null;
  }
  if (halted) halt(halted);
  if ((cmd.goto || inputs) && !halted) await checkMachine(() => page.evaluate(fingerprint.probe), done, inputs);
  const paceKey = `page:${idOf(page)}`;
  if (cmd.googleLogin && !halted) {
    await pace.gap(paceKey);
    // 🔵 Press the site's "Sign in with Google" button so the agent enters through the Google
    //    session the seeded profile is already signed into (item 3 the master asked for). We try
    //    structural selectors then text labels (googlelogin.js, ordered precise→loose) and click
    //    the first that resolves to a real, visible element. If none is found we say so — we do
    //    NOT click something that merely mentions Google.
    const gl = require('./googlelogin');
    let clickedWith = null;
    await ensureVisible(page);                       // a 409 must not turn into "no button found" below
    for (const strat of gl.candidateStrategies()) {
      try {
        let loc;
        if (strat.kind === 'selector') loc = page.locator(strat.value).first();
        else loc = page.getByText(new RegExp(strat.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')).first();
        if (await loc.count() === 0) continue;
        if (!(await loc.isVisible().catch(() => false))) continue;
        await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        await humanClick(page, loc, 8000, () => acted.add(cmd));
        clickedWith = `${strat.kind}:${strat.value}`;
        break;
      } catch { /* try the next strategy */ }
    }
    if (clickedWith) { done.push(`google-login (${clickedWith})`); result.googleLogin = { clicked: clickedWith }; await page.waitForTimeout(1500); }
    else { result.googleLogin = { clicked: null, note: 'no Google sign-in button found on this page' }; }
  }
  if (cmd.collect) {
    // 🔴 Collecting is scroll → extract → dedupe → repeat. Each step has a way to lie:
    //    scrolling that has hit the end still "succeeds", and X re-renders the same posts
    //    as you scroll, so without deduping a "100 posts" run happily returns 15 posts
    //    seven times and reports 105.
    // 🔵 Everything the page returns goes through collect.js, which is unit-tested against
    //    fake DOMs — the engine here only drives the loop and writes the file.
    const col = require('./collect');
    // 🔴 Check the page actually loaded BEFORE blaming the collector. Reported by a user
    //    2026-09-28: `wb collect` returned "0 posts from ?" on a profile, and they spent
    //    20 minutes hunting a collector bug — the browser was not rendering ANY page
    //    (example.com came back blank too). The count was true and useless: it could not
    //    distinguish "this account has no posts" from "nothing loaded at all".
    //    So say which one it is. A tool that stays quiet about the difference sends the
    //    person debugging in the wrong direction, which is worse than saying nothing.
    const pageState = await page.evaluate(`(() => ({
      url: location.href,
      title: document.title,
      bodyLen: document.body ? document.body.innerText.length : 0,
    }))()`).catch((e) => ({ failed: e.message.split('\n')[0] }));
    if (pageState.failed || pageState.url === 'about:blank'
        || (!pageState.title && pageState.bodyLen < 40)) {
      result.collect = {
        error: 'the page did not load, so there was nothing to collect — this is not a '
          + 'collector failure'
          + (pageState.failed ? ` (could not read the page: ${pageState.failed})`
            : ` (url ${pageState.url}, title ${JSON.stringify(pageState.title)}, `
              + `${pageState.bodyLen} chars of text)`),
        hint: 'Check the browser itself first: `wb go https://example.com` — if that is '
          + 'blank too, the problem is the browser, not the site. Restart the engine '
          + '(`wb down; wb up`); if it is still blank, a utility-world buildup is holding '
          + 'playwright down and only a Chrome restart clears it (ask the user first, it '
          + 'may be their window).',
      };
      done.push('collect (page not loaded)');
    }
    // 🔵 Fall through the normal path (journal, response shape) rather than returning early:
    //    an early return would skip the journal and answer in a different shape than every
    //    other command. `pageFailed` carries the "already explained" state down the branch.
    const pageFailed = !!result.collect;
    const plat = pageFailed ? null : col.platformFor(page.url());
    if (pageFailed) {
      // the reason is already in result.collect — do not overwrite it with "no collector"
    } else if (!plat) {
      result.collect = { error: `no collector for ${page.url()} — supported: ${Object.keys(col.PLATFORMS).join(', ')}` };
    } else {
      const want = Number(cmd.count) > 0 ? Number(cmd.count) : 50;
      let days = Number(cmd.days) > 0 ? Number(cmd.days) : null;
      // 🔴 A platform whose page carries no dates cannot honour --days. Silently ignoring it
      //    would return every post while the caller believes they asked for the last month —
      //    the filter would look applied and be absent. Drop it and say so in the result.
      let daysIgnored = null;
      if (days && plat.noDates) { daysIgnored = days; days = null; }
      const seen = new Set();
      const rows = [];
      let stalled = 0;
      let lastHeight = 0;
      // 🔴 Bound the loop by BOTH a scroll cap and a stall counter. A count target alone
      //    never terminates on an account with fewer posts than asked for.
      for (let i = 0; i < 120 && rows.length < want; i += 1) {
        const batch = await page.evaluate(plat.extract).catch(() => []);
        col.mergeRows(seen, rows, batch, plat.shape, days);
        if (rows.length >= want) break;
        const pos = await page.evaluate(col.SCROLL_STEP).catch(() => null);
        // 🔵 "Nothing new appeared" is the real end signal — height alone keeps growing
        //    for a moment after the last batch. Require a few quiet rounds.
        if (!pos || pos.h === lastHeight) stalled += 1; else stalled = 0;
        lastHeight = pos ? pos.h : lastHeight;
        if (stalled >= 3) break;
        await page.waitForTimeout(900);
      }
      const trimmed = rows.slice(0, want);
      const payload = {
        source: page.url(),
        platform: plat.name,
        collectedAt: new Date().toISOString(),
        requested: want,
        withinDays: days,
        count: trimmed.length,
        posts: trimmed,
      };
      // 🔴 Write to a file and hand back the path. A hundred posts inlined into the reply
      //    is how an agent's context dies mid-task; the agent reads what it needs.
      const outPath = typeof cmd.out === 'string' && cmd.out
        ? cmd.out
        : require('path').join(require('os').tmpdir(),
          `wbcollect-${plat.name}-${Date.now()}.json`);
      try {
        // 🔵 Create the parent directory rather than failing on it. Reported 2026-09-28:
        //    `--out /some/new/dir/posts.json` threw ENOENT, the engine answered with a
        //    non-JSON body, and `wb` printed a raw Python traceback — for a situation the
        //    tool can simply handle. Collecting 100 posts and then discarding them because
        //    a folder was missing is the wrong trade.
        const outDir = require('path').dirname(outPath);
        if (outDir && outDir !== '.') require('fs').mkdirSync(outDir, { recursive: true });
        require('fs').writeFileSync(outPath, JSON.stringify(payload, null, 2));
        result.collect = {
          file: outPath, count: trimmed.length, platform: plat.name, source: payload.source,
          // 🔵 A short preview so the caller can sanity-check without opening the file —
          //    and so "it collected nothing" is visible immediately rather than after a read.
          preview: trimmed.slice(0, 3).map((p) => ({ at: p.at, likes: p.likes, text: (p.text || '').slice(0, 70) })),
        };
        if (trimmed.length < want) {
          result.collect.note = `Asked for ${want}, found ${trimmed.length}`
            + (days ? ` within ${days} days` : '') + ' — the page ran out.';
        }
        if (daysIgnored) {
          result.collect.daysIgnored = `--days ${daysIgnored} was NOT applied: `
            + `${plat.name} pages carry no post dates, so nothing could be filtered by age.`;
        }
      } catch (e) {
        result.collect = { error: `collected ${trimmed.length} posts but could not write ${outPath}: ${e.message}` };
      }
      done.push(`collect (${trimmed.length})`);
    }
  }
  if (cmd.video) {
    // 🔴 Reading a page that holds a video and reporting only its text is not reading the
    //    page. The <video> element almost always carries a blob: URL, which cannot be
    //    fetched — so before this existed the honest answer was "I can see a video is
    //    there, I cannot see what is in it", and the usual answer was silence.
    //    We hand the PAGE url to yt-dlp (it knows the real stream for X/YouTube/Reddit/…),
    //    then cut frames the agent can actually look at with Read.
    // 🔵 Deliberately URL-based: no Chrome call, so it also works on the raw-CDP fallback
    //    and adds no utility world.
    const target = typeof cmd.video === 'string' && /^https?:/.test(cmd.video)
      ? cmd.video : page.url();
    try {
      const got = await mediawatch.get(target, { maxFrames: cmd.maxFrames, whisperModel: cmd.whisper, transcribe: !cmd.noTranscript });
      result.video = got;
      done.push(`video (${got.frames.length} frames)`);
    } catch (e) {
      // 🔴 Name the page we tried. "yt-dlp failed" against the wrong URL sent someone
      //    debugging the network when the tab had simply navigated away.
      result.video = { error: e.message, pageUrl: target };
    }
  }
  if (cmd.click && !halted) {
    // 🔴 Say what was actually clicked, not what was asked for. A selector that matches
    //    the wrong element still "succeeds", and the caller carries on believing the
    //    cursor is somewhere it is not. Measured 2026-08-25: someone aimed at a composer,
    //    hit the search box, and typed a character into the middle of a URL — the log
    //    said `click <selector>` either way.
    const el = page.locator(cmd.click).first();
    await requireMatch(page, cmd.click, 'click');
    await ensureVisible(page);
    // 🔵 Bring it into view first. A person scrolls to what they are clicking; playwright
    //    will too, but only within its own timeout — doing it as a separate step means a
    //    long page does not eat the click budget and fail on something perfectly usable.
    // 🔴 But do NOT let scrolling fail the whole click. Some elements never satisfy
    //    scrollIntoViewIfNeeded — a fixed/sticky node, a zero-size hit target, a first
    //    match that is an off-screen skip-link — and it then burns its full timeout and
    //    throws, turning a clickable element into a 500. Measured 2026-09-04: click 'a'
    //    on toonkit hit an off-screen link and threw `scrollIntoViewIfNeeded: Timeout
    //    9989ms`. click() does its own scrolling, so a shorter, non-fatal pre-scroll is
    //    a nicety, not a gate — swallow its failure and let click() try.
    // 🔵 0.35.0: humanClick brings it into view with the wheel (bringIntoView) and falls back
    //    to the same short, non-fatal programmatic scroll when the wheel cannot move it.
    await pace.gap(paceKey);
    const scrolledNote = await sendPaced(cmd, () => el.evaluate(pace.probe, null, { timeout: 5000 }), done, (hit) => humanClick(page, el, undefined, hit));
    pace.done(paceKey);
    if (scrolledNote) done.push(scrolledNote);
    let what = cmd.click;
    try {
      const d = await Promise.race([
        el.evaluate((n) => {
          const label = n.getAttribute('aria-label') || n.getAttribute('data-testid')
            || n.getAttribute('placeholder') || n.getAttribute('name') || '';
          // 🔴 A button's own words only: an input's value may be a password.
          const text = (/^(input|textarea|select)$/i.test(n.tagName) ? (/^(button|submit|reset)$/i.test(n.type || '') ? n.value : '') : n.innerText || '').trim().slice(0, 40);
          return `${n.tagName.toLowerCase()}${label ? ` [${label}]` : ''}${text ? ` "${text}"` : ''}`;
        }),
        new Promise((res) => { setTimeout(() => res(null), 2000); }),
      ]);
      if (d) what = `${cmd.click} -> ${d}`;
    } catch { /* describing it is a nicety; the click already happened */ }
    done.push(`click ${what}`);
  }
  if (cmd.upload && !halted) {
    await ensureVisible(page);
    const session = await page.context().newCDPSession(page);
    try {
      result.upload = await upload.put({
        send: (m, q) => session.send(m, q), cdpBase: CDP, ...cmd.upload, beforeEach: () => pace.gap(paceKey), onInput: () => acted.add(cmd),
      });
    } finally { await session.detach().catch(() => {}); }
    done.push(`upload -> ${cmd.upload.selector}`);
  }
  if (cmd.type && !halted) {
    // 🔴 Type like a person by default: focus the field, then send real keystrokes.
    //
    //    This used to be page.fill, which sets the value in one shot — something no
    //    human does, in a tool whose whole point is driving a browser the way a person
    //    would. It breaks on any site that re-renders while you type. Measured
    //    2026-08-25 on X's composer: the same 92-character string arrived complete
    //    without a link, and truncated to 55 with one, losing everything before the URL
    //    as the site rebuilt the field around a link preview. The command reported
    //    success both times.
    //
    //    🔴 0.34.0: no fast/fixed-delay variant any more (refused at the top of act()).
    const { selector, text } = cmd.type;
    await requireMatch(page, selector, 'type');
    await ensureVisible(page);
    await pace.gap(paceKey);
    const note = await humanType(page, page.locator(selector).first(), text, () => acted.add(cmd));
    pace.done(paceKey);
    if (note) done.push(note);
    // 🔵 Never log what was typed — it may be a password.
    done.push(`type -> ${selector}`);
  }
  if (cmd.press && !halted) {
    // 🔴 Accept Control+a as well as Control+A. Playwright wants the exact key name, so
    //    a lowercase letter in a chord silently presses something else — measured
    //    2026-08-25: `Control+a` did not select all, and the Backspace after it deleted
    //    a single character instead of the field.
    const keys = String(cmd.press).split('+');
    const norm = keys.map((k, i) => (i === keys.length - 1 && k.length === 1 ? k.toUpperCase() : k)).join('+');
    // 🔵 Human timing here too: a beat before, and the key held 45–110ms (human.js).
    await ensureVisible(page);
    await pace.gap(paceKey);
    const hit = async (on) => {
      await human.sleep(human.flight());
      on();
      await page.keyboard.press(norm, { delay: human.dwell() });
    };
    if (pressesSend(cmd.press)) {
      await sendPaced(cmd, async () => pace.onKey(await page.evaluate(pace.probe, null), isSpace(cmd.press)), done, hit, /^enter$/i.test(cmd.press));
    } else await hit(() => acted.add(cmd));
    pace.done(paceKey);
    done.push(`press ${norm}`);
  }
  // What the input led to — a submit can land on a captcha or a second-factor page.
  if (inputs && !halted) {
    halted = await checkChallenge(true);
    if (halted) halt(halted);
  }

  // 🔵 Who is driving this tab, kept outside the page. `wb tabs` shows it, `wb close` uses it.
  if (!await recordOwner(page, cmd.agent, tab)) {
    result.ownerWarning = 'could not record this tab as yours (Chrome did not give its id in time) — '
      + `"wb close --agent ${cmd.agent}" may not find it until the next command on it.`;
  }
  // Leftovers of this agent (a popup, a tab from before the engine restarted) go when it moves on.
  if (cmd.goto) {
    const here = await targetIdOf(page);
    if (here) await closeOld(cmd.agent, tablife.tabsOf(CDP, cmd.agent).filter((id) => id !== here), `${cmd.agent || ''}::${tab}`);
  }
  if (cmd.wait) { await page.waitForTimeout(Math.min(cmd.wait, 15000)); done.push(`wait ${cmd.wait}ms`); }

  // Run JS — equivalent to typing straight into the console.
  // 🔴 This runs arbitrary code in the page context, which is another reason this
  //    engine must stay bound to 127.0.0.1 only.
  let evalResult;
  let evalError;
  // 🔴 eval can click and submit as well as any input step, so it stops with them.
  if (cmd.eval && halted) done.push('eval not run — the page needs a person');
  if (cmd.eval && !halted) {
    acted.add(cmd);                                 // idem: eval can press anything
    try {
      const out = await secretfield.guarded(() => secretfield.valuesOf(page), () => page.evaluate((src) => {
        // eslint-disable-next-line no-new-func
        const v = (0, eval)(src);
        // Non-serializable values such as DOM nodes fall back to a string
        try { JSON.stringify(v); return v; } catch { return String(v); }
        // 🔵 false = the page's own world: `wb eval` is documented as typing into the console, so
        //    it must see the page's variables. Everything else runs isolated.
      }, cmd.eval, undefined, false));
      evalResult = out;
      done.push('eval');
    } catch (e) {
      evalError = e.message.split('\n')[0];
      done.push('eval(failed)');
    }
    // What the eval led to — it may have pressed a submit.
    halted = await checkChallenge(true);
    if (halted) halt(halted);
  }

  // 🔴 Always return which account window this ran in. Without it you can work under
  //    the wrong account and never know — that is where incidents like mail sent from
  //    the wrong account start.
  let usedProfile = null;
  try {
    const p = await accountOf(page.context());
    usedProfile = p ? (profileNameOf(p) || p) : null;
  } catch { /* keep going even if it cannot be read */ }

  // 🔴 Say whose tab this was, not just which name it had. Tabs are keyed by
  //    (agent, tab), so two callers using the default `main` are on two different
  //    pages — and the reply said `tab: "main"` to both. Reported 2026-08-31: someone
  //    compared `curl {"read":true}` against `wb read`, got different pages, and spent
  //    the afternoon hunting a client-side parser bug. There was no bug. `wb` attaches
  //    an agent name and the bare curl does not, so they were reading different tabs
  //    and nothing in either answer said so.
  // 🔵 Merge, do not re-declare. Handlers above already wrote into `result` (collect/video/
  //    googleLogin); assigning a fresh object here would silently drop their output.
  Object.assign(result, { tab, agent: cmd.agent || null, account: usedProfile, done });
  if (evalResult !== undefined) result.result = evalResult;
  if (evalError) result.evalError = evalError;
  if (gotoHttpStatus !== undefined) result.httpStatus = gotoHttpStatus;

  // Query console / errors / failed requests. Can be narrowed with filter (a regex).
  if (cmd.console || cmd.errors || cmd.network) {
    const L = logsOf(page);
    const rx = cmd.filter ? new RegExp(cmd.filter, 'i') : null;
    const take = (arr, n) => (rx ? arr.filter((x) => rx.test(JSON.stringify(x))) : arr)
      .slice(-(n || 50));
    if (cmd.console || cmd.errors) {
      // 🔴 An eval can log what it read: the same values are hidden here.
      const R = secretfield.hide(await readConsole(page), await secretfield.valuesOf(page));
      if (cmd.console) result.console = take(R.console, cmd.limit);
      if (cmd.errors) result.errors = take(R.errors, cmd.limit);
    }
    if (cmd.network) result.network = take(L.requests, cmd.limit);
  }
  // 🔴 Read first, and never let one part take the others down with it. Reported
  //    2026-08-31: `{read:true, shot:true}` on a heavy feed returned
  //    `{"error":"page.screenshot: Timeout"}` and nothing else — the page summary was
  //    already gathered and got thrown away with the exception. A collector reading
  //    three platforms got zero characters from all of them, and the reply blamed the
  //    screenshot, which is not what the caller wanted.
  //    Partial results beat none: say what failed, keep what worked.
  // Taken before the look, so the page is never older than it says.
  if (sees(cmd, inputs)) result.sinceInputMs = pace.since(paceKey);
  if (cmd.read || cmd.goto || cmd.click || cmd.press || cmd.newtab) {
    // 🔴 Cap it. `summarize` walks the DOM, and on an infinite-scroll feed the DOM
    //    keeps growing while it walks — x.com/home never returned, not even at 180s.
    //    goto has a 30s guard; this had none, so the guard on one step was undone by
    //    the next.
    const TIMED_OUT = Symbol('read-timeout');
    const summary = await Promise.race([
      summarize(page).catch((e) => ({ _failed: e.message.split('\n')[0] })),
      new Promise((res) => { setTimeout(() => res(TIMED_OUT), 30000); }),
    ]);
    if (summary === TIMED_OUT) {
      // 🔴 Do not blame the page. `summarize` not returning in 30s has two very different
      //    causes and the message must not assert one it did not observe. Reported
      //    2026-09-04: read timed out on a small, static page (measured 1ms of actual
      //    DOM work), and the old wording — "the page kept changing" — sent the reporter
      //    hunting for an infinite re-render in their own code that was not there.
      //    The other cause is playwright's execution-context path being stalled by
      //    accumulated utility worlds, which we can detect WITHOUT adding one: if the raw
      //    CDP endpoint answers instantly while page.evaluate hangs, Chrome is fine and
      //    the fault is the connection. Restarting Chrome is the only thing that clears it.
      const cdpFast = await rawCdpAlive();
      let rendererWasDead = false;
      // 🔴 Ask THIS TAB before blaming the connection. If Chrome answers but this page's
      //    renderer does not, nothing about the engine or the socket is wrong and no restart
      //    helps — the tab itself is gone. Closing it is the whole fix, and the caller can
      //    simply run the command again (a new tab opens). Measured 2026-10-03: x.com sat dead
      //    for hours while the engine told three people to restart things that were fine.
      //    🔵 This check only runs on a path that has ALREADY spent 30s, so its 2.5s is cheap.
      const tabAlive = cdpFast ? await pageRendererAlive(page) : null;
      if (cdpFast && tabAlive === false) {
        let closed = false;
        try { await page.close({ runBeforeUnload: false }); closed = true; } catch { /* already gone */ }
        // 🔵 Drop it from the agent's tab map too, or the next command reuses the corpse.
        try {
          for (const [k, p] of tabs.entries()) if (p === page) tabs.delete(k);
        } catch { /* map shape changed; the close above is what matters */ }
        result.readError = closed
          ? 'read: this tab\'s renderer had stopped responding — Chrome and the engine are both '
            + 'fine (Chrome answered raw CDP instantly; so did the other tabs). Closed the dead '
            + 'tab. Run the command again and it will open a fresh one. '
            + '🔴 Do NOT restart the engine or Chrome for this — neither one would have removed '
            + 'the dead tab.'
          : 'read: this tab\'s renderer had stopped responding and it could not be closed. '
            + 'Chrome and the engine are fine. Close that tab by hand, or run the command with a '
            + 'different --tab name to get a fresh one.';
        // 🔵 Fall through on purpose. `result` was assembled above (tab/agent/account/done), but
        //    console/errors/network collection comes AFTER this point — returning here would
        //    silently drop whatever the caller also asked for. Set the message and continue;
        //    the branches below are all guarded on `summary`, which is TIMED_OUT here.
        rendererWasDead = true;
      }
      // 🔵 If raw CDP is instant while the read hung, the browser socket is half-dead — try to
      //    revive it now (one-shot, engine-wide) so the caller's NEXT request lands on a fresh
      //    socket without anyone restarting the engine by hand. If the revive establishes a new
      //    socket, say so; if it could not (world buildup, or already retried), fall back to the
      //    restart guidance. (idifference 2026-09-06.)
      // 🔴 Only try the socket story when the tab itself was alive. Reviving a healthy socket
      //    because a dead TAB timed out is what made the real cause invisible.
      const revived = !rendererWasDead && cdpFast && await reviveIfHalfDead(true);
      if (!rendererWasDead) result.readError = revived
        ? 'read: timed out after 30s on a half-dead browser socket (Chrome answered raw CDP '
          + 'instantly). Reconnected automatically on a fresh socket — just run the command '
          + 'again and it should go through. If it still times out, the fault is not the socket: '
          + 'restart the ENGINE ("wb down && wb up").'
        : cdpFast
        ? 'read: timed out after 30s. Chrome answers raw CDP instantly, so the page is '
          + 'fine — playwright cannot reach its execution context. First restart the ENGINE '
          + '("wb down && wb up") — the stale state is often in the engine\'s connection, and '
          + 'this touches nobody else\'s tabs. If that does not clear it, restart Chrome (get '
          + 'the master\'s OK — it closes open windows): utility worlds from earlier '
          + 'connections can build up inside Chrome. Do not retry, each attempt adds more. '
          + '(Not an endless feed.)'
        : 'read: timed out after 30s — the page may still be changing as it is read (an '
          + 'endless feed does this), or the read did not return. The page was not '
          + 'confirmed to be changing; this is what timed out, not what was observed.';
    } else if (summary && summary._failed) {
      result.readError = summary._failed;
    } else {
      result.page = summary;
      // 🔵 The moment a login form appears for a site whose credential is stored, fill it —
      //    so the agent does not have to stop at the login wall and call `wb login` by hand
      //    (requested 2026-09-06). Only fires when the vault is unlocked, a credential exists
      //    for this exact origin, and a visible password field is present. Does nothing
      //    otherwise. The AI never sees the secret; submit stays gated. Failure here must not
      //    fail the read, so it is reported in result.autologin.error instead.
      try {
        // Autofill types and may submit — the same stop applies before it does.
        let pre = result.challenge || null;
        const pwForm = summary && Array.isArray(summary.inputs) && summary.inputs.some((f) => (f.type || '').toLowerCase() === 'password');
        if (!pre && pwForm && !(cmd && cmd.noAutologin)) {
          pre = await checkChallenge();
          if (pre) halt(pre);
        }
        const af = pre ? null : await maybeAutofillLogin(page, cmd, summary);
        if (af) result.autologin = af;   // { origin, submitted, needsConfirm }
        // 🔴 The login form came back after an automatic login → the session is not taking.
        //    Hand over instead of filling again (repeat logins are how accounts get locked).
        if (af && af.again) {
          halt({ kind: 'login-expired', reason: af.again, url: summary.url });
        }
      } catch (e) { result.autologin = { error: `automatic login not done: ${e.message.split('\n')[0]}` }; }
    }
  }
  // A video or a recording on the page: start watching it now, hand over what is ready.
  if (result.page && !result.reconnect) result.media = await mediawatch.look((js) => page.evaluate(js));
  if (cmd.shot) {
    try {
      const buf = await Promise.race([
        page.screenshot({ fullPage: !!cmd.fullPage, timeout: 20000 }),
        new Promise((_, rej) => { setTimeout(() => rej(new Error('screenshot: timed out after 20s')), 21000); }),
      ]);
      result.screenshot_b64 = buf.toString('base64');
    } catch (e) {
      // The screenshot is evidence, not the answer. Losing it must not lose the rest.
      result.shotError = e.message.split('\n')[0];
    }
  }

  // Work journal (optional). Only recorded when WBROWSER_NOTES is set.
  // 🔴 Report journal failures in the response too — never allow a state where
  //    nothing gets recorded silently.
  const j = appendJournal(cmd, result, { agent: cmd.agent });
  if (!j.ok) result.journalError = j.why;
  else if (j.file) result.journal = j.file;

  return result;
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => resolve(b));
  });
}

const mine = (agent, asked) => ownbrowser.check({ num: BROWSER_NUM, cdp: CDP, agent, asked });
const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if (req.method === 'GET' && req.url === '/health') {
      // 🔵 Piggyback the open-tab snapshot on a call that already happens often, instead of
      //    adding a timer. Chrome never gets to run anything on its way down (a restart to
      //    apply a flag, a crash), so the list has to exist BEFORE it is needed — which means
      //    writing it while things are fine. Throttled, best-effort, never blocks the reply.
      //    Reported 2026-10-02: a restart left 1 of 2 tabs and the other survived only
      //    because a person had written the URL down first.
      try {
        const now = Date.now();
        if (now - lastTabSnapshot > 60000) {
          lastTabSnapshot = now;
          require('./tabsave')
            .save({ cdpBase: CDP, stateDir: stateDirFor(), cdpPort: CDP_PORT_FOR_SNAPSHOT })
            .catch(() => {});
        }
      } catch { /* a snapshot is a convenience; never let it affect /health */ }
      // 🔵 /health asks "is the engine alive". The browser not being up yet is not an
      //    engine error but a normal state — answer 200 and report it via browser:false.
      //    🔴 Returning 500 makes systemd / monitoring restart a perfectly healthy engine
      //    over and over (measured: 500 + ECONNREFUSED when no CDP).
      try {
        await connect();
        const v = ctx.pages();
        return res.end(JSON.stringify({
          ok: true, browser: true, cdp: CDP, openTabs: v.length,
          build: BUILD, startedAt: STARTED_AT, machine,
        }, null, 2));
      } catch (e) {
        // 🔴 Do not always say "the browser is not running". When Chrome is answering
        //    but we still cannot attach, that sentence sends people to start a browser
        //    that is already up, and the real cause goes unnamed. connect() distinguishes
        //    the two; carry its wording through instead of overwriting it.
        //    Measured 2026-08-25: the generic hint was on screen dozens of times while
        //    the actual problem was stale playwright contexts, and it never pointed there.
        const stale = /stale playwright contexts/i.test(e.message || '');
        // 🔴 ASK CHROME before saying it is not running. There is a third case the two
        //    branches below did not cover: Chrome is up and answering raw CDP, but playwright
        //    cannot attach for a reason that is neither "down" nor "stale contexts" —
        //    a version mismatch does exactly this (measured 2026-10-02: playwright 1.63
        //    bundles Chrome 153 and times out against Chrome 154, while /json/list returned
        //    29 pages in 13ms). Saying "the browser is not running" there sends someone to
        //    launch a browser that is already holding the master's 29 tabs, and the real
        //    cause goes unnamed. One cheap HTTP call tells us which world we are in.
        let chromeUp = null;      // null = we could not even ask
        let chromePages = null;
        try {
          const probe = await require('./rawcdp').getJSON(`${CDP}/json/list`);
          chromeUp = true;
          chromePages = probe.filter((t) => t.type === 'page').length;
        } catch { chromeUp = false; }
        return res.end(JSON.stringify({
          ok: true,               // the engine is alive
          browser: false,         // ...but WE could not attach to it
          chrome: chromeUp,       // 🔵 a separate fact: is Chrome itself there?
          openTabs: chromePages,
          cdp: CDP,
          build: BUILD, startedAt: STARTED_AT, machine,
          hint: stale
            ? 'Do not retry — close Chrome fully and run "wb up". Chrome answers but '
              + 'cannot be attached to, and each further attempt makes it worse.'
            : chromeUp
              ? `Chrome IS running (${chromePages} tabs) — do not start another one. `
                + 'The engine cannot attach to it. Try "wb down && wb up" first; if that '
                + 'does not help, set WBROWSER_FORCE_RAWCDP=1 to drive Chrome over raw CDP, '
                + 'which does not depend on playwright matching Chrome\'s version.'
              : 'The browser is not running — start it with node launch.js.',
          detail: e.message.split('\n')[0],
        }, null, 2));
      }
    }
    // 🔴 Session backup / restore. This is the only path where cookie 'values' travel.
    //    This endpoint is another reason the 127.0.0.1 binding is mandatory.
    // 🔴 Whose browser is this? Asked before anything that reads or drives it. (/act and /take say who
    //    they are in the body and are asked there; the rest may say it in a header.)
    const who = req.headers['x-wb-agent'];
    const askedFor = req.headers['x-wb-asked'] && decodeURIComponent(req.headers['x-wb-asked']);
    if (!['/act', '/take', '/release'].includes((req.url || '').split('?')[0])) mine(who, askedFor);
    if (req.method === 'GET' && req.url === '/session') {
      await connect();
      const c = ctx || browser.contexts()[0];
      const cookies = await c.cookies();
      return res.end(JSON.stringify({
        savedAt: new Date().toISOString(),
        profile: profileNameOf(await accountOf(c)) || null,
        cookies,
      }, null, 2));
    }
    if (req.method === 'POST' && req.url === '/session') {
      await connect();
      const c = ctx || browser.contexts()[0];
      const body = JSON.parse((await readBody(req)) || '{}');
      const cookies = body.cookies || [];
      if (!Array.isArray(cookies) || !cookies.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: 'cookies are empty' }));
      }
      // Do not add expired cookies — the browser would discard them anyway.
      const nowSec = Date.now() / 1000;
      const fresh = cookies.filter((k) => !k.expires || k.expires < 0 || k.expires > nowSec);
      await c.addCookies(fresh);
      return res.end(JSON.stringify({
        ok: true, added: fresh.length, skippedExpired: cookies.length - fresh.length,
      }, null, 2));
    }
    // --- credential vault endpoints (docs/DESIGN-credential-vault.md) ---
    // 🔴 These requests carry secrets in their bodies. They are NEVER journaled and NEVER
    //    echo a secret back. The AI driving wb does not call these — the wb CLI does, reading
    //    the user's own keystrokes. The engine binds to 127.0.0.1 only (mandatory here).
    if (req.method === 'POST' && req.url === '/cred/unlock') {
      // Hold the master passphrase for the engine's lifetime. Verify it by attempting a
      // decrypt of the existing vault (if any) so a wrong passphrase is caught now, not later.
      const body = JSON.parse((await readBody(req)) || '{}');
      const pass = body.passphrase;
      if (typeof pass !== 'string' || !pass) {
        res.statusCode = 400; return res.end(JSON.stringify({ error: 'passphrase required' }));
      }
      try {
        vault.loadPayload(CRED_VAULT_FILE, pass);   // throws on wrong passphrase / tamper
      } catch (e) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: 'could not unlock the vault with that passphrase' }));
      }
      credPassphrase = pass;
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && req.url === '/cred/enroll') {
      // Store a credential. Body: { origin, username, password, submitPolicy? }. Never logged.
      if (!credPassphrase) {
        res.statusCode = 409; return res.end(JSON.stringify({ error: 'vault is locked — unlock first' }));
      }
      const body = JSON.parse((await readBody(req)) || '{}');
      const { origin, username, password } = body;
      if (!origin || typeof password !== 'string' || !password) {
        res.statusCode = 400; return res.end(JSON.stringify({ error: 'origin and password are required' }));
      }
      const payload = vault.loadPayload(CRED_VAULT_FILE, credPassphrase);
      payload.sites[origin] = {
        username: username || '',
        password,
        submitPolicy: body.submitPolicy || 'confirm',   // confirm on first use per site
      };
      vault.savePayload(CRED_VAULT_FILE, payload, credPassphrase);
      credaudit.append(CRED_AUDIT_FILE, {
        ts: new Date().toISOString(), action: 'enroll', origin, user: username,
      });
      // 🔴 Echo nothing back but success — no username, no policy, certainly no password.
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && req.url === '/cred/login') {
      await tablife.begin(who, 'main');
      res.once('close', () => tablife.end(who, 'main'));
      // Autologin. Body: { origin, agent, tab?, confirmSubmit? }. Fills fields over CDP; the
      // secret goes value->field and never back to the caller.
      if (!credPassphrase) {
        res.statusCode = 409; return res.end(JSON.stringify({ error: 'vault is locked — unlock first' }));
      }
      const body = JSON.parse((await readBody(req)) || '{}');
      const { origin, agent } = body;
      if (!origin) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'origin required' })); }
      const payload = vault.loadPayload(CRED_VAULT_FILE, credPassphrase);
      const entry = payload.sites[origin];
      if (!entry) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: `no credential stored for ${origin} — enroll it first` }));
      }
      const page = await getTab(body.tab || 'main', null, false, agent);
      // 🔴 Same two stops as the automatic login: a page that needs a person, and a login form
      //    that is back on the same page soon after a submit. An explicit call is no safer in a loop.
      const notes = [];
      const c = await challenge.check(() => Promise.race([page.evaluate(challenge.SNAPSHOT_EXPR),
        new Promise((ok) => { setTimeout(() => ok(null), 3000); })]).catch(() => null), (n) => notes.push(n));
      if (c) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ error: `login not filled: ${c.reason}. ${challenge.HANDOVER}`, reconnect: true, challenge: c }));
      }
      let where = '';
      try { where = new URL(page.url()).pathname; } catch { /* about:blank and the like */ }
      const last = autologinTried.get(`${origin}${where}`);
      if (last && last.path === where && Date.now() - last.at < AUTOLOGIN_COOLDOWN_MS) {
        res.statusCode = 409;
        return res.end(JSON.stringify({ error: `a login was submitted on ${origin}${where} ${Math.round((Date.now() - last.at) / 60000)} min ago and the form is still here — not filling it again; a person has to sign in`, reconnect: true }));
      }
      const r = await fillLogin(page, origin, entry, { confirmSubmit: body.confirmSubmit === true });
      if (r.error) { res.statusCode = r.status || 500; return res.end(JSON.stringify({ error: r.error })); }
      if (r.submitted) autologinTried.set(`${origin}${where}`, { at: Date.now(), path: where });
      const all = [...notes, ...(r.notes || [])];
      return res.end(JSON.stringify(all.length ? { ...r, notes: all } : r));
    }
    // --- local site memory (which site for which task). Local file only; never sent to an LLM.
    if (req.method === 'POST' && req.url === '/memory/remember') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const { tag, origin } = body;
      if (!tag || !origin) {
        res.statusCode = 400; return res.end(JSON.stringify({ error: 'tag and origin are required' }));
      }
      const mem = sitememory.remember(sitememory.load(SITE_MEMORY_FILE),
        { tag, origin, ts: new Date().toISOString() });
      sitememory.save(SITE_MEMORY_FILE, mem);
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && req.url === '/memory/recall') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (!body.tag) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'tag required' })); }
      const hits = sitememory.recall(sitememory.load(SITE_MEMORY_FILE), body.tag);
      // 🔵 Empty is a valid, honest answer — the caller then asks or guesses, never gets a
      //    wrong site silently.
      return res.end(JSON.stringify({ ok: true, tag: body.tag, sites: hits }));
    }
    if (req.method === 'GET' && req.url === '/logins') {
      // What we are logged into. 🔴 Never return cookie 'values' — that is a
      // session-hijacking vector. Only count domain names and quantities.
      await connect();
      const out = [];
      for (const c of browser.contexts()) {
        const path = await accountOf(c);
        const cookies = await c.cookies();
        const roots = new Map();
        for (const ck of cookies) {
          const h = (ck.domain || '').replace(/^\./, '');
          const parts = h.split('.');
          const two = ['co', 'com', 'or', 'ne', 'go', 'ac'].includes(parts[parts.length - 2])
            ? parts.slice(-3) : parts.slice(-2);
          const root = two.join('.');
          if (root) roots.set(root, (roots.get(root) || 0) + 1);
        }
        out.push({
          profile: path ? (profileNameOf(path) || path) : null,
          totalCookies: cookies.length,
          domains: [...roots.entries()].sort((a, b) => b[1] - a[1])
            .map(([d, n]) => ({ domain: d, count: n })),
        });
      }
      return res.end(JSON.stringify({ contexts: out }, null, 2));
    }
    if (req.method === 'GET' && req.url === '/windows') {
      // Show open windows per account. When the user adds a profile it shows up here.
      await connect();
      const out = [];
      for (const c of browser.contexts()) {
        const path = await accountOf(c);
        const prof = path ? profileNameOf(path) : null;
        out.push({
          profilePath: path,
          profile: prof,
          isAgentOnly: !!(path && path.includes('.wbrowser')),
          tabs: c.pages().filter((p) => !p.isClosed())
            .map((p) => ({ url: p.url(), title: undefined })),
        });
      }
      return res.end(JSON.stringify({ windows: out }, null, 2));
    }
    if (req.method === 'GET' && req.url === '/tabs') {
      // 🔴 Listing tabs must not require playwright. The list is what someone reads to find
      //    out what happened — including when the attach is the thing that is broken, which is
      //    exactly when they need it most. Measured 2026-10-02: /tabs returned 502 "restart the
      //    engine" to a remote caller while Chrome was holding 35 tabs, and no restart would
      //    have helped (playwright 1.63 cannot attach to Chrome 154). Chrome's own /json/list
      //    answers this question directly, so ask it when we cannot attach.
      //    🔵 Degraded on purpose: no `named` tabs and no drivenBy, because those live in the
      //       engine's own map, and `via` says so rather than letting the caller assume.
      try {
        await connect();
      } catch (e) {
        let targets;
        try {
          targets = await require('./rawcdp').getJSON(`${CDP}/json/list`);
        } catch {
          throw e;                     // Chrome is not there either — report the original cause
        }
        const pages = targets.filter((t) => t.type === 'page');
        const named = [...tabs.entries()].filter(([, p]) => { try { return !p.isClosed(); } catch { return false; } })
          .map(([name, p]) => { try { return { name, url: p.url() }; } catch { return null; } })
          .filter(Boolean);
        return res.end(JSON.stringify({
          open: pages.map((t, i) => ({
            n: i + 1, id: t.id, url: t.url, title: t.title || null,
            drivenBy: null,            // 🔵 unknown on this path, not "nobody"
          })),
          named,
          via: 'rawcdp',
          degraded: 'listed over raw CDP because the engine could not attach to Chrome; '
            + '"drivenBy" is unknown on this path (it lives in the engine, not in Chrome)',
          attachError: String(e.message || e).split('\n')[0],
        }, null, 2));
      }
      // 🔵 Number the tabs. The number is what you hand to /take — it is how a person
      //    points at the screen they were on and says "carry on from here".
      const pages = ctx.pages().filter((p) => !p.isClosed());
      const driven = new Map();
      for (const [k, p] of tabs.entries()) if (!p.isClosed()) driven.set(p, k);
      const list = await Promise.all(pages.map(async (p, i) => ({
        n: i + 1,                          // position, for /take (which counts from the list)
        id: idOf(p),                       // 🔵 the permanent id — this is what [1-<id>] shows
        url: p.url(),
        title: await titleOf(p),
        // null = nobody is driving it, i.e. it is yours. The record covers tabs driven before
        // this engine started.
        drivenBy: driven.get(p) || await recordedDriver(p),
      })));
      const named = [...tabs.entries()].filter(([, p]) => !p.isClosed())
        .map(([name, p]) => ({ name, url: p.url() }));
      return res.end(JSON.stringify({ open: list, named }, null, 2));
    }
    if (req.method === 'POST' && req.url === '/take') {
      // Hand a tab you are on over to an agent, by its number from /tabs.
      //
      // 🔴 Only ever takes the tab that was named. Agents must not adopt a page on their
      //    own — see the note in getTab. This endpoint is the one exception, and it exists
      //    because the person asked for it explicitly.
      const body = JSON.parse((await readBody(req)) || '{}');
      mine(body.agent || who, body.asked || askedFor);
      await connect();
      const pages = ctx.pages().filter((p) => !p.isClosed());
      const idx = Number(body.n);
      if (!Number.isInteger(idx) || idx < 1 || idx > pages.length) {
        res.statusCode = 400;
        return res.end(JSON.stringify({
          error: `No tab ${body.n}. Run ./wb tabs — there are ${pages.length}.`,
        }, null, 2));
      }
      const page = pages[idx - 1];
      const agent = body.agent || '';
      const tabName = body.tab || 'main';
      // One tab per agent: what it had is closed (an earlier handed-over tab is given back).
      await tablife.begin(agent, tabName);
      try {
        const old = tablife.tabsOf(CDP, agent);
        tabs.set(`${agent}::${tabName}`, page);
        wireLogging(page);
        await recordOwner(page, agent, tabName, true);
        const tid = await targetIdOf(page);        // known by now when the record was made
        await closeOld(agent, old.filter((id) => id !== tid), `${agent}::${tabName}`);
      } finally { tablife.end(agent, tabName); }
      return res.end(JSON.stringify({
        taken: { n: idx, url: page.url(), title: await titleOf(page) },
        as: { agent, tab: tabName },
      }, null, 2));
    }
    if (req.method === 'POST' && req.url === '/release') {
      // Give the tab back. The agent stops driving it; the tab itself is left alone.
      const body = JSON.parse((await readBody(req)) || '{}');
      mine(body.agent || who, askedFor);
      const key = `${body.agent || ''}::${body.tab || 'main'}`;
      const page = tabs.get(key);
      if (!page) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: `Nothing held as '${key}'.` }, null, 2));
      }
      tabs.delete(key);
      const tid = page.isClosed() ? null : await targetIdOf(page);
      if (tid) owners.del(CDP, tid);
      return res.end(JSON.stringify({ released: key, url: page.isClosed() ? null : page.url() }, null, 2));
    }
    if (req.method === 'POST' && req.url === '/act') {
      const cmd = JSON.parse((await readBody(req)) || '{}');
      mine(cmd.agent || who, cmd.asked || askedFor);
      if (cmd.close && !Object.keys(cmd).some((k) => !['close', 'agent', 'tab', 'account', 'wait', 'asked'].includes(k))) {
        await tablife.ready(cmd.agent, null);
        const f = await finishTabs(cmd.agent, cmd.close);
        return res.end(JSON.stringify({ agent: cmd.agent, ...(f.did ? { done: [f.did] } : { notClosed: f.notClosed }) }));
      }
      if (cmd.idem == null) return res.end(JSON.stringify(await perform(cmd), null, 2));
      // 🔴 One key, one run (idem.js). Asked again → the first run's reply, never a second run.
      const prior = idem.begin(cmd.idem);
      if (prior.state === 'done') {
        return res.end(JSON.stringify({ ...prior.result, idem: { key: cmd.idem, replayed: true, at: new Date(prior.at).toISOString() } }, null, 2));
      }
      if (prior.state !== 'new') {
        const msg = prior.state === 'running'
          ? `idem "${cmd.idem}": the first run (started ${new Date(prior.at).toISOString()}) is still going — ask again later; it was not started twice`
          : `idem "${cmd.idem}": a run started ${new Date(prior.at).toISOString()} and did not finish cleanly (it failed or stopped for a person after clicking or typing, or the engine stopped), so whether it took effect is unknown. Check the site by hand; if it did not happen, clear the key with POST /idem/forget {"key":"…"} and send it again`;
        res.statusCode = 409;
        return res.end(JSON.stringify({ error: msg, idem: { key: cmd.idem, state: prior.state } }));
      }
      let out;
      // 🔴 Free the key only if nothing was clicked or typed. A run that failed or stopped for
      //    a person after its input started may have taken effect (the submit went through,
      //    then a second-factor page came up) — that key stays "unknown" until a person checks.
      try { out = await perform(cmd); } catch (e) { if (acted.has(cmd)) idem.unsure(cmd.idem); else idem.fail(cmd.idem); throw e; }
      // A fallback that skipped part of the request did not do the unit of work — never store
      // it as done (a later run with the same key would replay "done" for something not done).
      // A reply that carries an error (eval threw, the read or the shot failed) did not finish
      // either: replaying it as done would never run it again.
      const failedPart = out && (out.evalError || out.readError || out.shotError
        || (out.collect && out.collect.error) || (out.video && out.video.error) || (out.autologin && (out.autologin.error || out.autologin.submitError)));
      // (journalError is not here: the run did what it was asked; only its log line failed.)
      const clean = out && !out.reconnect && !out.unsupportedOnFallback && !failedPart;
      if (clean) idem.finish(cmd.idem, out);
      else if (acted.has(cmd)) idem.unsure(cmd.idem);
      else idem.fail(cmd.idem);
      return res.end(JSON.stringify({ ...out, idem: { key: cmd.idem, replayed: false } }, null, 2));
    }
    if (req.method === 'POST' && req.url === '/idem/forget') {
      const { key } = JSON.parse((await readBody(req)) || '{}');
      return res.end(JSON.stringify({ key, ...idem.forget(key) }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  } catch (e) {
    // 🔵 400 and 500 tell the caller different things: one means "fix your request",
    //    the other means "something here broke". Sending 500 for both makes a typo
    //    look like an outage, and the caller goes looking at the engine.
    const status = e.status || 500;
    // 🔴 Leave a trace in the log for anything that is not a plain bad-request (400).
    //    Reported 2026-09-04: a tab stopped answering CDP entirely — every act on it
    //    timed out — and the engine log did not gain a single line, so there was no
    //    trail to follow. A failure that returns 500 to the caller but writes nothing is
    //    the silent failure this project keeps guarding against. Timeouts especially:
    //    they are the signature of a tab or connection that has died, and they must be
    //    findable after the fact. 400s are the caller's typo and would only be noise.
    // 🔵 503 is the transient "reconnecting, retry shortly" state — a normal moment, not a
    //    failure, so it does not get a log line (it would only be noise).
    if (status >= 500 && status !== 503) {
      const line = e.message.split('\n')[0];
      const url = (req.url || '').split('?')[0];
      console.error(`[act-error] ${new Date().toISOString()} ${status} ${url}: ${line}`);
    }
    res.statusCode = status;
    res.end(JSON.stringify({ error: e.message.split('\n')[0] }, null, 2));
  }
});

// 🔴 Bind to 127.0.0.1 only. This engine drives the browser the user is logged into,
//    so leaving it open hands over every one of those sessions.
//    If it must be reached from elsewhere, put your own authenticating proxy in front of
//    it and keep this bind as it is. (An earlier note here pointed at a gate.js; no such
//    file has ever shipped with this project.)
// 🔴 Handle a failed listen — above all EADDRINUSE. Reported 2026-09-06 (idifference): an old
//    engine still held the port, so `wb up`'s new engine hit EADDRINUSE, which with no handler
//    became an uncaughtException and killed the NEW process — while the OLD engine kept answering
//    /health, so `wb status` showed ✅ and "I restarted into the new code" and "the old engine is
//    still running" became indistinguishable (the silent-failure this tool exists to prevent). So
//    say exactly what happened and exit non-zero, so `wb up` (which checks the exit code) reports
//    the failure instead of printing "Chrome already up" over a dead new engine.
server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error(
      `WBROWSER_ENGINE_PORT_IN_USE :${PORT} — another engine is already holding this port. `
      + `If it is a stale one from a previous run, stop it first ("wb down") then "wb up" again; `
      + `the new engine did NOT start, so anything answering on :${PORT} is the OLD one.`);
  } else {
    console.error(`WBROWSER_ENGINE_LISTEN_FAILED :${PORT} — ${(e && e.message) || e}`);
  }
  process.exit(1);
});
// Tabs nobody is using. 🔴 A sweep that fails says so; the next one tries again.
setInterval(() => {
  tablife.sweep(CDP).then((gone) => {
    for (const g of gone) forgetTabs(g.agent);
    for (const g of gone) console.log(`[tabs] closed ${g.closed} tab(s) of '${g.agent}' — unused for ${g.after / 60000} min`);
  }).catch((e) => { if (!/ECONNREFUSED/.test(e.message)) console.error(`[tabs] sweep failed: ${e.message.split('\n')[0]}`); });
}, Math.min(30000, tablife.IDLE_MS / 2)).unref();

// An agent's own browser that nobody has used for a while is closed, the way a person closes it
// (Browser.close — logins are written out), and this engine with it; `wb` starts both again.
// 🔴 Only under the own-browser rule, never browser 1, and never with a tab open that is not an
//    agent's leftover: a page a person opened, was handed back, or asked to keep holds it open.
async function quitIfUnused() {
  const p = ownbrowser.policy();
  if (p.ownBrowser !== true || BROWSER_NUM === '1') return;
  const min = Number(p.browserIdleMin);
  const limit = (min > 0 ? min : 30) * 60000;
  if (tablife.quietFor() < limit) return;
  const rec = owners.load(CDP);
  const blank = (u) => /^(about:blank|chrome:\/\/(newtab|new-tab-page|version).*|file:.*\/home\.html)$/.test(u || '');
  // The sweep closes what agents leave, by its own rules; only Chrome's very last tab can remain.
  const unused = (t, i, all) => { const r = rec[t.id]; return r ? all.length === 1 && !r.taken && !r.keep && !tablife.isHolding(r.agent) : blank(t.url); };
  const { getJSON } = require('./rawcdp');
  const open = (await getJSON(`${CDP}/json/list`)).filter((t) => t.type === 'page');
  if (!open.every(unused) || tablife.quietFor() < limit) return;
  const { webSocketDebuggerUrl } = await getJSON(`${CDP}/json/version`);
  console.log(`[own] unused for ${limit / 60000} min — closing this browser and its engine`);
  await new Promise((ok, no) => {
    const w = new WebSocket(webSocketDebuggerUrl);
    w.onopen = () => (tablife.quietFor() < limit ? no(new Error('a command came in — staying open')) : w.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
    w.onmessage = ok; w.onclose = ok; w.onerror = () => no(new Error('could not reach Chrome'));
    setTimeout(() => no(new Error('Browser.close: no answer in 10s')), 10000).unref();
  });
  process.exit(0);
}
setInterval(() => {
  quitIfUnused().catch((e) => { if (!/ECONNREFUSED/.test(e.message)) console.error(`[own] browser not closed: ${e.message.split('\n')[0]}`); });
}, 30000).unref();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`WBROWSER_ENGINE_UP http://127.0.0.1:${PORT}  → cdp ${CDP}`);
});

// 🔴 Let go of the browser on the way out.
//
//    Playwright creates an isolated "utility world" per frame when it attaches over CDP.
//    🔴 Chrome keeps those for the life of the browser: measured 2026-08-25, close()
//    does NOT remove them, so every fresh connectOverCDP leaves one per open tab behind
//    however it ends. They cost nothing sitting there, but the *next* connect receives
//    one executionContextCreated event for each — connect time grows with every
//    reconnect until it exceeds the timeout and the browser is effectively unusable.
//
//    🔵 So this handler is not the cure it first looks like. Normal operation attaches
//    once and reuses it (verified: running wb commands leaves the count flat), so the
//    cost lands on engine *restarts* — and closing cleanly does not reduce it. What this
//    does buy: Chrome stops treating us as an attached client the moment we exit, rather
//    than holding that state until it notices the socket died.
//
//    Measured 2026-08-25: after a handful of kill -9 during development, 723 stale
//    worlds had accumulated and connectOverCDP could not finish inside 25s. Chrome
//    itself was fine — a raw CDP command answered in 7ms — which is what makes this
//    so hard to diagnose from the symptom: every layer looks healthy except the one
//    doing the counting.
//
//    Only Chrome exiting clears them, so the fix has to be here: close the connection
//    on the way out. See also the stale-world check in connect().
let closing = false;
async function shutdown(sig) {
  if (closing) return;
  closing = true;
  try {
    if (browser && browser.isConnected()) await browser.close();
  } catch { /* going away regardless — never block exit on cleanup */ }
  process.exit(sig === 'SIGINT' ? 130 : 0);
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, () => { shutdown(sig); });
}
// 🔵 beforeExit covers a normal end-of-work exit; 'exit' itself is too late to await.
process.on('beforeExit', () => { shutdown('beforeExit'); });

// 🔴 Never let a stray rejection or exception take the whole engine down. Reported
//    2026-09-04: a few requests into the raw-CDP fallback the engine crashed — the caller
//    got an empty body (not even a 500), and the port went dead. A half-closed websocket
//    firing 'error' after its awaiters were gone is the likely path. The engine drives the
//    browser a whole session depends on; one bad request must fail that request, not the
//    process. Log it (so it is findable) and stay up.
process.on('unhandledRejection', (reason) => {
  const msg = (reason && reason.message) ? reason.message.split('\n')[0] : String(reason);
  console.error(`[unhandledRejection] ${new Date().toISOString()} ${msg}`);
});
process.on('uncaughtException', (err) => {
  console.error(`[uncaughtException] ${new Date().toISOString()} ${(err && err.message || err)}`);
});
