const test = require('node:test');
const assert = require('node:assert');
const { inputReason } = require('../evalguard');

test('code that clicks, fills or submits is refused', () => {
  for (const c of [
    'document.querySelector("b").click()', 'b?.click?.()', "b['click']()", 'f.requestSubmit()', 'f.submit ()',
    'e.dispatchEvent(new Event("input"))', 'i.value = "x"', 'i.value="x"', 'i.value += "x"', 'i["value"] = 1', 'c.checked = true',
    'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"x")',
    'HTMLElement.prototype.click.call(b)', 'document.querySelector("[contenteditable]").innerText = "x"', 'document.execCommand("insertText",false,"x")',
  ]) assert.ok(inputReason(c), c);
});

test('code that reads is not', () => {
  for (const c of [
    'document.title', 'i.value', 'i.value === "x"', 'i.value == 1', 'x.filter(i => i.value)', '[...a].map(n => ({ value: n.value }))',
    'i.checked', 'b.onclick', 'b.addEventListener("click", f)', 'document.querySelector("[data-click]").innerText',
    'const value = 1; value', 'json["submit"]', 'document.activeElement.innerText === "x"', 'r.submitted', 'f.files.length',
  ]) assert.strictEqual(inputReason(c), null, c);
});
