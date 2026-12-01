// One tab per agent, and none left behind (tablife.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

process.env.WBROWSER_OWNERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wblife-'));
const owners = require('../owners');
const life = require('../tablife');

let live; let base; let refuse = false;
const server = http.createServer((q, s) => {
  const m = q.url.match(/^\/json\/close\/(.+)$/);
  if (m && refuse) { s.statusCode = 404; return s.end('No such target id'); }
  if (m) { live.delete(m[1]); return s.end('Target is closing'); }
  return s.end(JSON.stringify([...live].map((id) => ({ id, type: 'page' }))));
});
test.before(() => new Promise((ok) => { server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; ok(); }); }));
test.after(() => server.close());
const MIN = 60000;
const set = (recs, others = ['person']) => {
  for (const id of Object.keys(owners.load(base))) owners.del(base, id);
  live = new Set([...others, ...Object.keys(recs)]);
  for (const [id, r] of Object.entries(recs)) owners.set(base, id, r);
};

test('an unused tab is closed, a tab in use and a person\'s tab are not', async () => {
  set({ a1: { agent: 'a', tab: 'main' }, b1: { agent: 'b', tab: 'main' } });
  await life.begin('a', 'main'); life.end('a', 'main');
  await life.begin('b', 'main');
  const now = Date.now() + 2 * life.IDLE_MS;
  assert.deepStrictEqual((await life.sweep(base, now)).map((g) => [g.agent, g.closed]), [['a', 1]]);
  assert.deepStrictEqual([...live].sort(), ['b1', 'person']);
  life.end('b', 'main');
  assert.deepStrictEqual(await life.sweep(base, Date.now() + life.IDLE_MS - MIN), []);
  assert.match(life.closedNote('a'), /unused/);
});

test('text not sent yet, or a page that wants a person, keeps the tab longer — not for ever', async () => {
  for (const [cmd, reply] of [[{ type: {} }, {}], [{ read: true }, { reconnect: true }]]) {
    set({ h1: { agent: 'h', tab: 'main' } });
    await life.begin('h', 'main'); life.end('h', 'main', cmd, reply);
    await life.begin('h', 'main'); life.end('h', 'main', { read: true }, {});
    assert.deepStrictEqual(await life.sweep(base, Date.now() + 2 * life.IDLE_MS), []);
    assert.strictEqual((await life.sweep(base, Date.now() + life.HOLD_MS + MIN))[0].closed, 1);
  }
});

test('the last tab in Chrome stays, and a handed-over tab is given back', async () => {
  set({ l1: { agent: 'l', tab: 'main' } }, []);
  assert.strictEqual(await life.finish(base, 'l'), 0);
  assert.ok(live.has('l1'));
  set({ t1: { agent: 't', tab: 'main', taken: true } });
  assert.strictEqual(await life.finish(base, 't'), 0);
  assert.ok(live.has('t1') && !owners.get(base, 't1'));
});

test('opening waits for the agent\'s other tab and then refuses', async () => {
  await life.begin('w', 'one');
  await assert.rejects(life.ready('w', 'two', 300), (e) => e.status === 409 && /one tab per agent/.test(e.message));
  let second = false;
  const p = life.begin('w', 'two').then(() => { second = true; });
  await new Promise((r) => { setTimeout(r, 250); });
  assert.strictEqual(second, false);
  life.end('w', 'one');
  await p;
  life.end('w', 'two');
});

test('closing waits its turn: never under a running command, and a new command waits for it', async () => {
  set({ c1: { agent: 'c', tab: 'main' } });
  await life.begin('c', 'main');
  assert.strictEqual(await life.finish(base, 'c'), null);
  assert.ok(live.has('c1'));
  life.end('c', 'main');
  const f = life.finish(base, 'c');
  let began = false;
  const b = life.begin('c', 'other').then(() => { began = true; });
  await new Promise((r) => { setImmediate(r); });
  assert.strictEqual(began, false);
  assert.strictEqual(await f, 1);
  await b;
  life.end('c', 'other');
});

test('a tab the person asked to keep stays until it is closed on purpose', async () => {
  set({ k1: { agent: 'k', tab: 'main', keep: 'leave the report open' }, k2: { agent: 'k', tab: 'b' } });
  assert.strictEqual(await life.finish(base, 'k'), 1);
  await life.sweep(base, Date.now() + 10 * life.HOLD_MS);
  assert.ok(live.has('k1') && owners.get(base, 'k1'));
  assert.strictEqual(await life.finish(base, 'k', true), 1);
});

test('another agent\'s tab is not closed, and a close Chrome refuses is not counted', async () => {
  set({ o1: { agent: 'o', tab: 'main' }, x1: { agent: 'x', tab: 'main' } });
  assert.strictEqual(await life.shut(base, 'o', ['x1']), 0);
  assert.ok(live.has('x1'));
  refuse = true;
  assert.strictEqual(await life.finish(base, 'o'), 0);
  refuse = false;
  assert.ok(owners.get(base, 'o1'));
});

test('tabs from before the engine started are closed, after the longer wait', async () => {
  set({ p1: { agent: 'fromBefore', tab: 'main' } });
  assert.deepStrictEqual(await life.sweep(base, Date.now() + 2 * life.IDLE_MS), []);
  assert.strictEqual((await life.sweep(base, Date.now() + life.HOLD_MS + MIN))[0].closed, 1);
});
