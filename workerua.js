// Service and shared workers present the same browser as the page.
//
// 🔴 identity.js overrides the UA per page session, and a page session does not reach a
//    service worker or a shared worker — they are their own targets. On a headless browser
//    the page said "Chrome" while its workers kept saying "HeadlessChrome", in the request
//    header and in navigator.userAgent (measured 2026-12-26, Linux headless Chrome 149).
//    One site telling two browsers apart is a tell; x.com runs both kinds of worker.
// 🔵 So one browser-level session auto-attaches every service/shared worker, paused before
//    its first line: the network override covers its requests, and because a worker's
//    navigator.userAgent is fixed at creation (Emulation.setUserAgentOverride is accepted
//    there and changes nothing — measured), navigator.userAgent/appVersion are redefined
//    in the worker. Only then do we release it.
// 🔴 Not a guarantee: patchright auto-attaches the same workers and releases them from its own
//    session without waiting for us (measured: workers ran ~1.4s before a delayed release of
//    ours). What holds is that our two commands, sent the instant the worker attaches, reach it
//    first — 15 of 15 workers over 8 fresh-profile runs said Chrome (2026-12-26). A worker
//    that refused the override is reported on the next goto, and the e2e check guards the
//    rest on a headless Linux Chrome.
// 🔴 Not reached: the browser's own download of the worker script still says HeadlessChrome
//    (no CDP session exists for it — measured: neither the page override, a per-worker
//    override nor browser-level Fetch interception changed it). Launching Chrome with
//    --user-agent would cover it but empties the high-entropy client hints (architecture,
//    bitness, fullVersionList — measured, Chrome 149), a worse tell. So it stays a known limit.
//    Needs Node 22+ (built-in WebSocket); below that the goto reply says so.
// ponytail: workers always get the desktop override — a phone (m.* host) tab's workers still
//    say desktop Chrome. Add per-origin mode if an m.* site turns out to check its workers.
// ponytail: the redefined getters are plain JS (their toString shows source). Make them
//    native-looking if a site is caught probing that.
const identity = require('./identity');

const SEND_MS = 3000;
let ready = null;          // one promise for the one browser-level session, shared by every caller
let live = null;           // the socket behind `ready`, so a stale socket's close cannot clear a newer one
const missed = [];         // workers that ran without the override, reported on the next goto

// Resolves to null when workers are covered (or need nothing), else a line for the reply.
// Lines about workers that slipped through since the last call are appended.
async function watch(cdpBase) {
  if (!ready) {
    const p = open(cdpBase).then((note) => {
      // 🔴 Only a live session is kept. "headed" or "cannot disguise" is re-read next time —
      //    Chrome can be restarted headed↔headless under a running engine (identity.js:14).
      if (ready === p && !live) ready = null;
      return note;
    }, (e) => { if (ready === p) ready = null; throw e; });
    ready = p;
  }
  const note = await ready;
  if (!missed.length) return note;
  const m = missed.splice(0);
  return [note, `${m.length} worker(s) ran still saying HeadlessChrome: ${m[0]}`].filter(Boolean).join(' · ');
}

async function open(cdpBase) {
  const v = await identity.browserVersion(cdpBase);
  if (!v.headless) return null;                        // a headed browser's workers already match
  const ov = identity.desktopOverride(v);
  if (!ov) return 'workers still say HeadlessChrome: this system\'s client hints cannot be reproduced';
  if (typeof WebSocket === 'undefined') throw new Error('needs Node 22+ (built-in WebSocket)');
  const patch = `(() => { const ua = ${JSON.stringify(ov.userAgent)}; const P = Object.getPrototypeOf(navigator);
    Object.defineProperty(P, 'userAgent', { get() { return ua; }, configurable: true, enumerable: true });
    Object.defineProperty(P, 'appVersion', { get() { return ua.slice(8); }, configurable: true, enumerable: true }); })()`;
  const url = (await (await fetch(`${cdpBase}/json/version`, { signal: AbortSignal.timeout(3000) })).json()).webSocketDebuggerUrl;
  const sock = new WebSocket(url);
  live = sock;
  let id = 0;
  const waiting = new Map();
  // Every send settles: with the reply, or with an error on timeout or close — never hangs.
  const send = (method, params, sessionId) => new Promise((res) => {
    const n = ++id;
    const t = setTimeout(() => { waiting.delete(n); res({ error: { message: `${method}: no reply in ${SEND_MS}ms` } }); }, SEND_MS);
    waiting.set(n, (d) => { clearTimeout(t); res(d); });
    try { sock.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })); }
    catch (e) { waiting.get(n)({ error: { message: `${method}: ${e.message}` } }); waiting.delete(n); }
  });
  sock.onclose = () => {
    if (live === sock) { live = null; ready = null; }  // the next goto opens a new one
    for (const r of waiting.values()) r({ error: { message: 'browser session for workers closed' } });
    waiting.clear();
  };
  sock.onmessage = async (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { const r = waiting.get(d.id); waiting.delete(d.id); if (r) r(d); return; }
    if (d.method !== 'Target.attachedToTarget') return;
    const s = d.params.sessionId;
    // 🔴 Both must land before it runs: a worker released first reads the old UA.
    //    Whatever happens it is released — a worker left paused would hang the site.
    const rs = await Promise.all([send('Network.setUserAgentOverride', ov, s), send('Runtime.evaluate', { expression: patch }, s)]);
    rs.push(await send('Runtime.runIfWaitingForDebugger', {}, s));
    const bad = rs.map((r) => (r.error && r.error.message) || (r.result && r.result.exceptionDetails && r.result.exceptionDetails.text)).find(Boolean);
    if (bad && missed.length < 20) missed.push(`${d.params.targetInfo.url.slice(0, 80)} (${bad})`);
  };
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('the browser session for workers did not open within 5s')), 5000);
    sock.onopen = () => { clearTimeout(t); res(); };
    sock.onerror = () => { clearTimeout(t); rej(new Error('could not open the browser session for workers')); };
  }).catch((e) => { if (live === sock) live = null; sock.close(); throw e; });
  const r = await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
    filter: [{ type: 'service_worker' }, { type: 'shared_worker' }] });
  if (r.error) { if (live === sock) live = null; sock.close(); throw new Error(r.error.message); }
  return null;
}

module.exports = { watch };
