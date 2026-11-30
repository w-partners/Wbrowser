// upload.js — put files into a page's file input, one at a time, cleaned first (media.js).
//
// 🔵 DOM.setFileInputFiles is what a chosen file is to Chrome: a real file on disk and trusted
//    input/change events. `send` is a CDP session on the page, so both lanes use the same path.
const fs = require('fs');
const os = require('os');
const path = require('path');
const media = require('./media');
const human = require('./human');

const fail = (status, m) => { const e = new Error(`upload: ${m}`); e.status = status; throw e; };

// 🔴 Chrome reads the file when the page asks for it, which can be long after this returns, so
//    the copy has to stay. Old ones are removed on the next upload.
function stage(cdpIsWindows) {
  let base = path.join(os.homedir(), '.wbrowser', 'uploads');
  const launch = cdpIsWindows ? require('./launch') : null;   // eslint-disable-line global-require
  if (cdpIsWindows) {
    const home = launch.windowsHomeFromWSL();
    if (typeof home !== 'string') fail(500, 'Chrome is on Windows and its home folder could not be found');
    base = path.join(home, '.wbrowser', 'uploads');
  }
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  for (const d of fs.readdirSync(base)) {
    const p = path.join(base, d);
    if (/^wb-/.test(d) && Date.now() - fs.statSync(p).mtimeMs > 86400000) fs.rmSync(p, { recursive: true, force: true });
  }
  return { dir: fs.mkdtempSync(path.join(base, 'wb-')), forChrome: (p) => (cdpIsWindows ? launch.toWindowsPath(p) : p) };
}

async function put({ send, cdpBase, selector, files, beforeEach = async () => {}, onInput = () => {} }) {
  if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string' || !path.isAbsolute(f))) {
    fail(400, 'files must be a list of absolute paths');
  }
  const ver = await (await fetch(`${cdpBase}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
  const { dir, forChrome } = stage(process.platform === 'linux' && /Windows NT/.test(ver['User-Agent'] || ''));
  // All of them are cleaned before the first goes in: a bad third file must not leave two posted.
  const ready = files.map((f, i) => media.prepare(f, fs.mkdtempSync(path.join(dir, 'f-')), i + 1));
  const find = async () => {
    const { root } = await send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector })
      .catch((e) => fail(400, `"${selector}" is not a CSS selector (${e.message.split('\n')[0]})`));
    if (!nodeId) fail(404, `no element matches ${selector}`);
    const { node } = await send('DOM.describeNode', { nodeId });
    const at = node.attributes || [];
    const attr = (k) => { for (let i = 0; i < at.length; i += 2) if (at[i] === k) return at[i + 1]; return null; };
    if (node.nodeName !== 'INPUT' || (attr('type') || '').toLowerCase() !== 'file') fail(422, `${selector} is <${node.nodeName.toLowerCase()}>, not a file input (try input[type=file])`);
    return nodeId;
  };
  const held = async () => {                       // how many files the input has now
    const { object } = await send('DOM.resolveNode', { nodeId: await find() });
    try {
      const r = await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(){return this.files.length}', returnByValue: true });
      return r.result.value;
    } finally { await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
  };
  const sent = [];
  for (const f of ready) {
    if (sent.length) {
      await human.sleep(human.rand(1500, 4000));
      // The page did not take the first one out of the field: a second would replace it.
      if (await held() > 0) {
        return { files: sent, stopped: `${files.length - sent.length} file(s) not put in — the field still holds the one before, and another would replace it. `
          + 'Use the page\'s own "add" button, then upload the next.' };
      }
    }
    await beforeEach();
    const nodeId = await find();
    onInput();
    await send('DOM.setFileInputFiles', { nodeId, files: [forChrome(f.path)] });
    sent.push({ name: f.name, kind: f.kind, cleaned: f.cleaned, bytes: f.bytes });
  }
  return { files: sent };
}

module.exports = { put };
