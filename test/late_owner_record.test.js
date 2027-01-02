// A tab whose id Chrome gives late must still be recorded (2027-01-02: on a host at load 400 the
// record was dropped after 800ms, and 577 tabs on no record piled up — nobody ever closes those).
// Lifts the real function text out of engine.js and runs it against fakes, like the other engine tests.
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
const CODE = ['async function targetIdOf(', 'async function recordOwner(']
  .map((h) => extract(SRC, h)).join('\n');
assert.match(SRC, /const OWNER_ID_MS = 15000;/, 'the record waits 15s for an id');

// OWNER_ID_MS is shortened here so the test runs in seconds; the 15s value is asserted above.
function load(ownerMs = 1500) {
  const db = {}; const errors = [];
  const sb = {
    CDP: 'http://x', setTimeout, clearTimeout, Promise, OWNER_ID_MS: ownerMs,
    targetIds: new WeakMap(), recording: new WeakMap(),
    owners: { get: (c, id) => db[id], set: (c, id, r) => { db[id] = r; } },
    idOf: () => 1, adoptPopups: () => {},
    console: { error: (m) => errors.push(m) },
  };
  vm.createContext(sb);
  vm.runInContext(`${CODE}\nthis.recordOwner = recordOwner; this.targetIdOf = targetIdOf;`, sb);
  return { recordOwner: sb.recordOwner, targetIdOf: sb.targetIdOf, recording: sb.recording, db, errors };
}
// A page whose id arrives after `ms` (never, when ms is null).
function slowPage(ms, id = 'T1') {
  const page = { isClosed: () => false };
  page.context = () => ({ newCDPSession: async () => ({
    send: () => new Promise((r) => { if (ms != null) setTimeout(() => r({ targetInfo: { targetId: id } }), ms); }),
    detach: async () => {},
  }) });
  return page;
}

test('an id in time is recorded', async () => {
  const { recordOwner, db } = load();
  assert.strictEqual(await recordOwner(slowPage(10), 'a', 'main'), true);
  assert.strictEqual(db.T1.agent, 'a');
});

test('an id slower than 800ms is still recorded (it used to be dropped)', async () => {
  const { recordOwner, db, errors } = load();
  assert.strictEqual(await recordOwner(slowPage(1000), 'a', 'main'), true);
  assert.deepStrictEqual({ agent: db.T1.agent, tab: db.T1.tab }, { agent: 'a', tab: 'main' });
  assert.strictEqual(errors.length, 0);
});

test('a scan that only needs the id in passing still gives up at 800ms', async () => {
  const { targetIdOf } = load();
  const t0 = Date.now();
  assert.strictEqual(await targetIdOf(slowPage(3000)), null);
  assert.ok(Date.now() - t0 < 2000);
});

test('an id that never comes is said in the log, not dropped silently', async () => {
  const { recordOwner, db, errors } = load(300);
  assert.strictEqual(await recordOwner(slowPage(null), 'a', 'main'), false);
  assert.strictEqual(db.T1, undefined);
  assert.match(errors.join('\n'), /was not recorded/);
});


test('while its record waits, the tab is marked so no reaper takes it as a leftover', async () => {
  const { recordOwner, recording } = load();
  const page = slowPage(300);
  const rec = recordOwner(page, 'a', 'main');
  assert.ok(recording.has(page));
  await rec;
  assert.ok(!recording.has(page));
  assert.match(SRC, /if \(!rec && \(waiting \|\| recording\.has\(p\)\)\) continue;/, 'the reaper honours the mark');
  assert.match(SRC, /const tid = \(await targetIdOf\(p\)\) \|\| targetIds\.get\(p\);/, 'and sees an id the record got meanwhile');
});

test('two records of one tab: the first to finish does not lift the other\'s mark', async () => {
  const { recordOwner, recording } = load();
  const page = slowPage(null);                       // never answers: both wait until OWNER_ID_MS
  const a = recordOwner(page, 'a', 'main');
  await new Promise((r) => setTimeout(r, 200));
  const b = recordOwner(page, 'a', 'main');
  await a;
  assert.ok(recording.has(page), 'still marked while the second waits');
  await b;
  assert.ok(!recording.has(page));
});
