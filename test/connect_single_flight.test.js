// The engine must not leave browser connections behind (2026-12-30: one engine held 27 to Chrome).
// Like fallback_recovery.test.js, this lifts the real function text out of engine.js and runs it
// against fakes in a vm, so it tests the shipped code, not a copy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
function extract(src, head) {
  const start = src.indexOf(head);
  assert.ok(start >= 0, `${head} not found in engine.js`);
  let i = src.indexOf('{', start); let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces extracting ${head}`);
}
// The shared-attach slot is taken from the source too: if its declaration goes, this fails.
const DECL = SRC.match(/^let attaching = null;$/m);
const CODE = `${DECL ? DECL[0] : ''}\n${extract(SRC, 'function connectOverCDPBounded(')}\n${extract(SRC, 'async function connectOnce(')}`;

let made = 0; const dropped = [];
function load({ connect, timeout }) {
  const sb = { chromium: { connectOverCDP: connect }, CDP: 'http://x', CONNECT_TIMEOUT: timeout, newArtifactsDir: () => `/tmp/wb-a${++made}`, dropArtifactsDir: (d) => dropped.push(d), setTimeout, clearTimeout, Promise, Math };
  vm.createContext(sb);
  vm.runInContext(`${CODE}\nthis.bounded = connectOverCDPBounded;`, sb);
  return sb.bounded;
}
const fakeBrowser = () => { const b = { closed: 0, on: (ev, f) => { b.gone = f; }, close: async () => { b.closed += 1; if (b.gone) b.gone(); } }; return b; };

test('requests that arrive during one attach share it — no second connection', async () => {
  let calls = 0;
  const bounded = load({ timeout: 1000, connect: () => { calls += 1; return new Promise((r) => setTimeout(() => r(fakeBrowser()), 30)); } });
  const got = await Promise.all([bounded(), bounded(), bounded()]);
  assert.strictEqual(calls, 1);
  assert.ok(got[0] === got[1] && got[1] === got[2]);
  await bounded();
  assert.strictEqual(calls, 2, 'after it settles, the next call attaches again');
});

test('after a failed attach the next call tries afresh — the reconnect is not handed the old failure', async () => {
  let calls = 0;
  const bounded = load({ timeout: 1000, connect: async () => { calls += 1; if (calls === 1) throw new Error('Timeout 1ms exceeded'); return fakeBrowser(); } });
  await assert.rejects(bounded(), /Timeout/);
  const b = await bounded();
  assert.strictEqual(calls, 2);
  assert.strictEqual(b.closed, 0);
});

test('an attempt that lands after the wall-clock stop is closed, not kept by nobody', async () => {
  const late = fakeBrowser();
  const bounded = load({ timeout: 10, connect: () => new Promise((r) => setTimeout(() => r(late), 60)) });
  await assert.rejects(bounded(), /did not return within/);
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(late.closed, 1);
});

test('each attach gets its own artifacts folder, removed when it ends', async () => {
  // 2027-01-02: without a folder playwright awaits mkdtemp between "socket open" and its cleanup; a
  // timeout there left the socket open for good — 5,887 of them on one engine.
  let opts;
  const bounded = load({ timeout: 1000, connect: async (url, o) => { opts = o; return fakeBrowser(); } });
  const b = await bounded();
  const dir = opts.artifactsDir;
  assert.match(dir, /^\/tmp\/wb-a\d+$/);
  assert.ok(!dropped.includes(dir), 'kept while connected');
  await b.close();
  assert.ok(dropped.includes(dir), 'removed on disconnect');
  const failing = load({ timeout: 1000, connect: async (url, o) => { opts = o; throw new Error('Timeout 1ms exceeded'); } });
  await assert.rejects(failing(), /Timeout/);
  await new Promise((r) => setImmediate(r));
  assert.ok(dropped.includes(opts.artifactsDir), 'removed when the attach fails');
});

// tryRecoverFromFallback / reviveIfHalfDead, real text, with the module state they close over.
function loadState(fnHead, deps) {
  const st = { reconnectFailed: true, reconnecting: false, browser: null, ctx: null, tabs: new Map(), ...deps.state };
  const sb = {
    get reconnectFailed() { return st.reconnectFailed; }, set reconnectFailed(v) { st.reconnectFailed = v; },
    get reconnecting() { return st.reconnecting; }, set reconnecting(v) { st.reconnecting = v; },
    get browser() { return st.browser; }, set browser(v) { st.browser = v; },
    get ctx() { return st.ctx; }, set ctx(v) { st.ctx = v; },
    get tabs() { return st.tabs; },
    clearDegraded: () => { st.reconnectFailed = false; },
    console: { error() {} }, process: { env: {} }, Date, Promise, setTimeout, ...deps.fns,
  };
  vm.createContext(sb);
  vm.runInContext(`${extract(SRC, fnHead)}\nthis.fn = ${fnHead.match(/function (\w+)/)[1]};`, sb);
  return { fn: sb.fn, st };
}
const liveBrowser = (contexts = [{}]) => { const b = { closed: 0, on() {}, isConnected: () => !b.closed, contexts: () => contexts, close: async () => { b.closed += 1; } }; return b; };

test('recover: another request recovered during the raw-CDP check — its browser is not closed', async () => {
  const fresh = liveBrowser();
  let attaches = 0;
  const { fn, st } = loadState('async function tryRecoverFromFallback(', { fns: {
    rawCdpAlive: async () => { st.browser = fresh; st.reconnectFailed = false; return true; },
    connectOverCDPBounded: async () => { attaches += 1; return liveBrowser(); },
  } });
  assert.strictEqual(await fn(), true);
  assert.strictEqual(fresh.closed, 0);
  assert.strictEqual(st.browser, fresh);
  assert.strictEqual(attaches, 0);
});

test('recover: an attached browser with no context is closed, not dropped open', async () => {
  const empty = liveBrowser([]);
  const { fn } = loadState('async function tryRecoverFromFallback(', { fns: {
    rawCdpAlive: async () => true, connectOverCDPBounded: async () => empty,
  } });
  assert.strictEqual(await fn(), false);
  assert.strictEqual(empty.closed, 1);
});

test('revive: a browser another request attached during the close wait is kept', async () => {
  const stale = liveBrowser(); const fresh = liveBrowser();
  const { fn, st } = loadState('async function reviveIfHalfDead(', { state: { reconnectFailed: false, browser: stale }, fns: {
    rawCdpAlive: async () => true,
    connect: async () => {},
  } });
  stale.close = async () => { stale.closed += 1; st.browser = fresh; };
  assert.strictEqual(await fn(true), true);
  assert.strictEqual(st.browser, fresh, 'the fresh browser was nulled and left open');
});

test("an old connection's 'disconnected' does not clear the browser in use", () => {
  const handlers = SRC.match(/\.on\('disconnected', \(\) => \{[^\n]*\}\);/g) || [];
  assert.ok(handlers.length >= 2, 'expected the disconnected handlers in connect() and tryRecoverFromFallback()');
  for (const h of handlers) assert.match(h, /if \(browser === b\)/, `unguarded handler: ${h}`);
});
