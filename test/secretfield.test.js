const test = require('node:test');
const assert = require('node:assert');
const { hide, guarded, isSecret, VALUES } = require('../secretfield');

test('a secret value is hidden wherever it turns up in an answer', () => {
  const v = ['hunter"2!', '123'];
  assert.deepStrictEqual(hide({ a: 'x hunter"2! y', b: ['123', 'a123b', 123], c: JSON.stringify({ p: 'hunter"2!' }), 'hunter"2!': 1, d: null, e: true }, v),
    { a: 'x (hidden) y', b: ['(hidden)', 'a123b', '(hidden)'], c: '{"p":"(hidden)"}', '(hidden)': 1, d: null, e: true });
  assert.strictEqual(hide('as it is', []), 'as it is');
});

test('an eval is not run unchecked, and its error hides the value too', async () => {
  let ran = false;
  await assert.rejects(guarded(async () => { throw new Error('gone'); }, async () => { ran = true; }), /not run/);
  assert.strictEqual(ran, false);
  await assert.rejects(guarded(async () => ['s3cret'], async () => { throw new Error('at s3cret'); }), { message: 'at (hidden)' });
  let n = 0;   // seen only after the eval
  assert.strictEqual(await guarded(async () => ((n += 1) === 1 ? [] : ['s3cret']), async () => 's3cret'), '(hidden)');
});

test('which fields are secret', () => {
  globalThis.getComputedStyle = (n) => ({ webkitTextSecurity: n.mask || 'none' });
  const f = (o) => isSecret({ tagName: 'INPUT', type: 'text', value: 'x', name: '', id: '', placeholder: '', labels: [], ...o, getAttribute: (k) => (o.attr || {})[k] || null });
  for (const o of [{ type: 'password' }, { name: 'userPassword' }, { id: 'login-pw' }, { id: 'loginPw' }, { placeholder: '비밀번호' }, { mask: 'disc' },
    { attr: { autocomplete: 'one-time-code' } }, { attr: { autocomplete: 'section-a cc-number' } }, { attr: { autocomplete: 'current-password' } },
    { name: 'cvc' }, { labels: [{ innerText: '카드번호' }] }, { attr: { 'aria-label': 'OTP' } }]) assert.ok(f(o), JSON.stringify(o));
  for (const o of [{ name: 'q' }, { name: 'email' }, { type: 'submit', name: 'password' }, { id: 'compass' }, { name: 'powder' }, { type: 'checkbox', name: 'show_password' }]) assert.ok(!f(o), JSON.stringify(o));
  assert.doesNotThrow(() => new Function(`return ${VALUES.replace(/\)\(/, ')||(')}`)); // it is valid source
});
