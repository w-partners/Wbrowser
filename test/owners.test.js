// Whose tab is whose lives outside the page (owners.js), and nothing is written into pages.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.WBROWSER_OWNERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-owners-'));
const owners = require('../owners');
const { chooseCandidates } = require('../rawcdp');
const CDP = 'http://127.0.0.1:9999';

test('records survive, match the agent exactly, and are pruned by live tabs', () => {
  owners.set(CDP, 'A', { agent: 'bob', tab: 'main', id: 1 });
  owners.set(CDP, 'B', { agent: 'bobby', tab: 'main', id: 2 });
  assert.deepStrictEqual(owners.idsOf(CDP, 'bob'), ['A']);
  assert.deepStrictEqual(owners.load('http://127.0.0.1:9998'), {}, 'another browser is another record');
  owners.prune(CDP, []);
  assert.strictEqual(Object.keys(owners.load(CDP)).length, 2, 'no answer from Chrome prunes nothing');
  owners.prune(CDP, ['B']);
  assert.strictEqual(owners.get(CDP, 'A'), null);
  owners.del(CDP, 'B');
  assert.deepStrictEqual(owners.load(CDP), {});
});

test('an unreadable record is an error, not "nobody owns anything"', () => {
  fs.writeFileSync(owners.fileFor(CDP), '{broken');
  assert.throws(() => owners.load(CDP), /not valid JSON/);
  fs.unlinkSync(owners.fileFor(CDP));
});

test('the fallback never borrows a tab that is not on record for this agent', () => {
  const pages = [{ id: 'A', title: 'me' }, { id: 'B', title: 'x' }];
  assert.deepStrictEqual(chooseCandidates(pages, 'me', ['B']).map((t) => t.id), ['B']);
  assert.throws(() => chooseCandidates(pages, 'me', []), /no tab stamped/, 'a page title claims nothing');
});

test('the engine writes no marker into pages', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'engine.js'), 'utf8');
  for (const bad of ['window.__wbrowser', 'document.title =', 'addInitScript', 'exposeFunction']) {
    assert.ok(!src.includes(bad), `engine.js must not contain ${bad}`);
  }
  assert.ok(!/require\('playwright'\)/.test(src));
});
