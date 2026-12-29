const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.WBROWSER_SUBMITS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-pace-'));
const pace = require('../pace');

const CDP = 'http://127.0.0.1:9';
const at = (over) => ({ key: false, host: 'a.com', page: 'https://a.com/x', age: 1e9, label: 'Post', nth: 0, submit: false, link: false, password: false, longField: true, body: 'hi', content: 'hi', ...over });

test('since: null before any input, then the time from the end of the last one', async () => {
  assert.strictEqual(pace.since('s'), null);
  await pace.gap('s');
  pace.done('s');
  await new Promise((r) => { setTimeout(r, 60); });
  const ms = pace.since('s');
  assert.ok(ms >= 55 && ms < 1000, String(ms));
  assert.deepStrictEqual(pace.GAP_MS, [800, 2500]);   // the spacing itself stays
});

test('what counts as sending', () => {
  assert.strictEqual(pace.kindOf(at()), 'send');
  assert.strictEqual(pace.kindOf(at({ label: '게시' })), 'send');
  assert.strictEqual(pace.kindOf(at({ label: 'Posts' })), null);
  assert.strictEqual(pace.kindOf(at({ content: '', body: '' })), null);                  // opens a composer
  assert.strictEqual(pace.kindOf(at({ label: 'Go', submit: true })), 'send');            // a textarea in its form
  assert.strictEqual(pace.kindOf(at({ label: 'Search', submit: true, body: '' })), null);
  assert.strictEqual(pace.kindOf(at({ password: true })), null);                         // a login
  assert.strictEqual(pace.kindOf(at({ label: '결제하기', content: '', body: '' })), 'pay');
  assert.strictEqual(pace.kindOf(at({ label: 'Buy', link: true, content: '', body: '' })), null);
  assert.strictEqual(pace.kindOf(at({ key: true })), 'send');
  assert.strictEqual(pace.kindOf(at({ key: true, longField: false, body: '' })), null);  // Enter in a search box
  assert.strictEqual(pace.kindOf(at({ key: true, longField: false, body: 'x' })), 'send');
  assert.strictEqual(pace.kindOf(at({ label: 'Send code' })), null);
  assert.strictEqual(pace.onKey(at({ key: true }), true), null);                         // Space while writing
  assert.ok(pace.onKey(at(), true));                                                     // Space on a button
  assert.strictEqual(pace.kindOf(null), null);
});

test('the same content is not sent twice, unless meant; an undone one does not count', () => {
  const now = Date.now();
  const p = at({ host: 'b.com', page: 'https://b.com/' });
  pace.reserve(CDP, p, 'send', { now });
  assert.throws(() => pace.reserve(CDP, p, 'send', { now: now + 1000 }), (e) => e.status === 409);
  pace.reserve(CDP, { ...p, content: 'other' }, 'send', { now });
  pace.reserve(CDP, p, 'send', { now: now + 1000, explicit: true });
  pace.reserve(CDP, p, 'send', { now: now + pace.REPEAT_MS + 2000 });
  const buy = at({ host: 'f.com', label: 'Buy', content: '', body: '' });
  pace.reserve(CDP, buy, 'pay', { now });
  pace.reserve(CDP, { ...buy, nth: 1 }, 'pay', { now });
  assert.throws(() => pace.reserve(CDP, buy, 'pay', { now }), (e) => e.status === 409);
  const q = at({ host: 'c.com', page: 'https://c.com/' });
  pace.reserve(CDP, q, 'send', { now })();
  pace.reserve(CDP, q, 'send', { now });
});

test('the daily limit is per site, holds for explicit keys too, and no content is stored', () => {
  const now = new Date(2026, 0, 2, 12).getTime();
  for (let i = 0; i < 3; i += 1) pace.reserve(CDP, at({ host: 'd.com', content: `secret text ${i}` }), 'send', { now, max: 3 });
  assert.throws(() => pace.reserve(CDP, at({ host: 'd.com', content: 'n' }), 'send', { now, max: 3, explicit: true }), (e) => e.status === 429);
  pace.reserve(CDP, at({ host: 'e.com', content: 'n' }), 'send', { now, max: 3 });
  pace.reserve(CDP, at({ host: 'd.com', content: 'n' }), 'send', { now: now + 86400000, max: 3 });
  assert.ok(!fs.readFileSync(pace.fileFor(CDP), 'utf8').includes('secret text'));
});

test('a broken record stops sending instead of lifting the limit', () => {
  fs.writeFileSync(pace.fileFor('http://127.0.0.1:10'), 'x');
  assert.throws(() => pace.reserve('http://127.0.0.1:10', at(), 'send'), (e) => e.status === 500);
});

test('two input steps on one page are spaced, also when they arrive together', async () => {
  const t = Date.now();
  await pace.gap('p');
  assert.ok(Date.now() - t < 200);
  await Promise.all([pace.gap('p'), pace.gap('p')]);
  assert.ok(Date.now() - t >= 2 * pace.GAP_MS[0] - 5);
});

test('posts on one site are spaced 10–15 min, whatever the text; short sends are not', () => {
  const now = Date.now();
  const long = (t) => at({ host: 'g.com', content: t.repeat(pace.POST_CHARS) });
  pace.reserve(CDP, long('a'), 'send', { now });
  assert.throws(() => pace.reserve(CDP, long('b'), 'send', { now: now + 5 * 60000, explicit: true }), (e) => e.status === 429);
  pace.reserve(CDP, at({ host: 'g.com', content: 'short reply' }), 'send', { now: now + 60000 });
  pace.reserve(CDP, long('c'), 'send', { now: now + pace.POST_GAP_MS[1] + 1000 });
  assert.throws(() => pace.reserve(CDP, at({ host: 'h.com', content: 'x'.repeat(pace.POST_CHARS) }), 'send', { now, software: true }), (e) => e.status === 409);
  pace.reserve(CDP, at({ host: 'h.com', content: 'short' }), 'send', { now, software: true });
  // A chat message (Send button, or Enter) is not a post, however long.
  pace.reserve(CDP, at({ host: 'g.com', label: 'Send', content: 'm'.repeat(pace.POST_CHARS) }), 'send', { now: now + 2000 });
  pace.reserve(CDP, at({ host: 'g.com', key: true, label: '', content: 'k'.repeat(pace.POST_CHARS) }), 'send', { now: now + 3000 });
  assert.strictEqual(pace.kindOf(at({ label: '발행' })), 'send');
  assert.strictEqual(pace.kindOf(at({ label: '발행일', submit: false })), null);
});

test('going straight to a write page is refused; the site itself is not', () => {
  assert.ok(pace.directWrite('https://blog.naver.com/PostWriteForm.naver?blogId=x'));
  assert.ok(pace.directWrite('https://blog.naver.com/someone/postwrite'));
  assert.ok(pace.directWrite('https://x.tistory.com/manage/newpost/'));
  assert.ok(pace.directWrite('https://cafe.naver.com/ca-fe/cafes/1/articles/write'));
  assert.strictEqual(pace.directWrite('https://blog.naver.com/someone'), null);
  assert.strictEqual(pace.directWrite('https://www.naver.com/'), null);
  assert.strictEqual(pace.directWrite('not a url'), null);
  assert.ok(pace.directWrite('https://brunch.co.kr/write'));
  assert.strictEqual(pace.directWrite('https://x.tistory.com/manage/posts'), null);
  assert.strictEqual(pace.directWrite('https://x.tistory.com/manage/postsetting'), null);
  assert.strictEqual(pace.directWrite('https://brunch.co.kr/writers'), null);
  assert.strictEqual(pace.directWrite('https://example.com/?x=postwrite'), null);
});
