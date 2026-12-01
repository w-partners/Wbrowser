// ownbrowser.js — on a machine that says so, an agent drives its own browser and no other.
//
// Turned on by ~/.wbrowser/policy.json:
//   { "ownBrowser": true, "browserIdleMin": 30, "shared": { "<agent>": "<YYYY-MM-DD>" } }
//   shared: who may still use browser 1, until the end of that day. Everyone else is refused.
// No file → off (a plain clone drives the Chrome you are signed into, as before).
//
// 🔵 Who owns which browser is in the registry browsers.py writes; this only reads it. The check is
//    here, in the engine, so it holds for `wb`, MCP, cron and a hand-written HTTP call alike.
// 🔴 It trusts the agent name a command carries, and it cannot see a program that talks to Chrome's
//    own debugging port without going through an engine.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const POLICY = path.join(os.homedir(), '.wbrowser', 'policy.json');
const REGISTRY = path.join(process.env.WBROWSER_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'wbrowser'), 'browsers.json');

// 🔴 Missing → the default. Unreadable → throw: a broken rule file must not read as "no rules".
function read(file, dflt) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return dflt; throw e; }
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error(`${file} is not valid JSON — nothing runs until it is fixed`), { status: 409 }); }
}
const bad = (what) => { throw Object.assign(new Error(`${POLICY}: ${what} — nothing runs until it is fixed`), { status: 409 }); };
// 🔴 A rule that is there but written wrong stops everything, the same as a broken file.
function policy() {
  const p = read(POLICY, {});
  if (!p || typeof p !== 'object' || Array.isArray(p)) bad('not an object');
  if ('ownBrowser' in p && typeof p.ownBrowser !== 'boolean') bad('"ownBrowser" must be true or false');
  for (const [a, d] of Object.entries(p.shared || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) bad(`"shared" for '${a}' must be a date like 2026-12-08`);
  }
  return p;
}
const on = () => policy().ownBrowser === true;

// A name that says nobody in particular cannot own a browser.
const nobody = (agent) => !agent || /^(agent@|mcp$)/.test(agent);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// Why this agent may not use this browser, or null. `asked`: what the person said when they asked
// for it — allowed, and written down.
function why({ num, cdp, agent, asked }) {
  const p = policy();
  if (p.ownBrowser !== true) return null;
  if (typeof asked === 'string' && asked.trim().length >= 2) {
    fs.appendFileSync(path.join(path.dirname(POLICY), 'asked.log'),
      `${JSON.stringify({ at: new Date().toISOString(), agent: agent || '', browser: num, asked: asked.trim() })}\n`, { mode: 0o600 });
    return null;
  }
  const how = 'Run `wb` without -b: it uses your own browser (started for you, same profile every time). '
    + 'If the user asked for this one, say so with --asked "<what they said>".';
  if (Number(num) === 1) {
    const until = agent && Object.hasOwn(p.shared || {}, agent) && p.shared[agent];
    if (until && today() <= until) return null;
    return `the shared browser is not for agents on this machine${until ? ` (the exception for '${agent}' ended ${until})` : ''}. ${how}`;
  }
  const b = (read(REGISTRY, { browsers: [] }).browsers || []).find((x) => x.num === Number(num));
  if (!b || Number(new URL(cdp).port) !== 9300 + b.num) return `this engine is not a registered browser's. ${how}`;
  if (nobody(agent)) return `'${agent || ''}' is nobody in particular, and each browser belongs to one agent. Name yourself with --agent (or WIN_AGENT). ${how}`;
  if (b.owner !== agent) return `browser ${b.num} '${b.name}' ${b.owner ? `belongs to '${b.owner}'` : 'has no owner'}, not '${agent}'. ${how}`;
  return null;
}
function check(o) {
  const w = why(o);
  if (w) throw Object.assign(new Error(w), { status: 403 });
}

// This agent's own engine, its browser started if need be. Null when the rule is off.
function engineFor(agent) {
  if (!on()) return null;
  const out = execFileSync(path.join(__dirname, 'wb'), [...(nobody(agent) ? [] : ['--agent', agent]), '_engine'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 120000 }).trim().split('\n').pop().split('\t');
  return { agent: out[0], engine: out[1] };
}

module.exports = { on, policy, why, check, engineFor, POLICY };
