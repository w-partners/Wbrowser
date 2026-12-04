// fingerprint.js — is this browser presenting the same machine as last time?
//
// 🔴 It only looks and says. Nothing is faked: an override is per-tab and per-session, workers do
//    not see it, and a mismatch between the two is a tell of its own. The way to fix a wrong value
//    is to start Chrome right (WBROWSER_LANG, WBROWSER_TZ, a machine with a GPU).
const fs = require('fs');
const os = require('os');
const path = require('path');

// Runs in the page, in the engine's own world; the canvas is never attached to the document.
function probe() {
  // A tab presenting a phone (m. sites) is not what this machine looks like.
  if (/Android|iPhone|Mobile/i.test(navigator.userAgent)) return null;
  const gl = document.createElement('canvas').getContext('webgl');
  const x = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    languages: [...navigator.languages].join(','),
    platform: navigator.platform,
    renderer: gl ? String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none',
  };
}

const FIELDS = ['timezone', 'languages', 'platform', 'renderer'];
// No WebGL at all, or WebGL drawn on the CPU: either way, no real GPU (headless).
const software = (seen) => !!seen && (seen.renderer === 'none' || SOFTWARE.test(seen.renderer));
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

// The warnings for what was observed. `before` is the record of earlier runs, or null.
function compare(seen, before, want = {}) {
  const w = [];
  if (software(seen)) w.push(`WebGL is drawn in software (${seen.renderer}) — sites can read that`);
  if (want.tz && seen.timezone !== want.tz) w.push(`timezone is ${seen.timezone}, WBROWSER_TZ asks for ${want.tz} — set the system's timezone and restart Chrome`);
  if (want.lang && seen.languages.split(',')[0] !== want.lang) w.push(`language is ${seen.languages}, WBROWSER_LANG asks for ${want.lang} — restart Chrome`);
  if (before) for (const f of FIELDS) if (before[f] !== seen[f]) w.push(`${f} changed: ${before[f]} → ${seen[f]}`);
  return w;
}

const fileFor = (cdpBase) => path.join(
  process.env.WBROWSER_FINGERPRINT_DIR || path.join(os.homedir(), '.wbrowser'),
  `fingerprint-${new URL(cdpBase).port || '80'}.json`,
);

// Compare with the record, writing the first one. A change stays a warning until the file is
// removed — accepting a new machine is the person's call, not the engine's.
function check(cdpBase, seen) {
  const f = fileFor(cdpBase);
  let before = null;
  try { before = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${f} cannot be read (${e.message}) — fix or remove it`);
  }
  if (!before) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(seen), { mode: 0o600 });
  }
  const changed = !!before && FIELDS.some((k) => before[k] !== seen[k]);
  const warnings = compare(seen, before, { tz: (process.env.WBROWSER_TZ || '').trim(), lang: (process.env.WBROWSER_LANG || '').trim() });
  if (changed) warnings.push(`if this change is right, remove ${f}`);
  return { seen, warnings };
}

module.exports = { probe, compare, check, fileFor, software };
