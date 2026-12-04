// tablife.js — one tab per agent, and none left behind.
//
// 🔵 The record is owners.js (Chrome's target ids), and closing goes over Chrome's HTTP endpoint, so
//    this holds on both lanes and for tabs opened before this engine started.
// 🔴 Only tabs on record are ever closed. A tab a person handed over (`wb take`) is given back, not
//    closed; one the person asked to keep (`--keep`) stays for KEEP_MS; and the last tab in Chrome stays —
//    closing it would quit the browser.
// 🔴 While an agent's tabs are being closed its next command waits, so nothing is closed mid-command.
const owners = require('./owners');
const { closeTarget, getJSON } = require('./rawcdp');

// Minutes a tab may sit unused. Bounded on both ends: this has no off switch.
const minutes = (name, dflt) => {
  const v = Number(process.env[name] || dflt);
  return Math.min(120, Math.max(0.1, Number.isFinite(v) ? v : dflt)) * 60000;
};
const IDLE_MS = minutes('WBROWSER_TAB_IDLE_MIN', 5);
// Text typed and not sent yet, or a page that wants a person: somebody may be looking at it.
const HOLD_MS = Math.max(IDLE_MS, minutes('WBROWSER_TAB_HOLD_MIN', 60));
// 🔴 `--keep` used to mean for ever, and the only check is that the reason is 2+ characters, so
//    an agent could keep any tab it liked and they piled up (master 2026-12-04: "agents keep
//    adding tabs without end"). A kept tab now stays this long after it was kept, then goes.
const KEEP_MS = Math.max(HOLD_MS, minutes('WBROWSER_TAB_KEEP_MIN', 60));

const started = Date.now();
const last = new Map();      // agent -> when its last command ended
const holding = new Set();   // agents with unsent text, or waiting for a person
const busy = new Map();      // agent -> Map(tab -> commands running now)
const closing = new Map();   // agent -> how many closings run now
const closedIdle = new Map(); // agent -> when its tab was closed for sitting idle

const name = (agent) => agent || '';
const othersOf = (a, tab) => [...(busy.get(a) || new Map()).keys()].filter((t) => t !== tab);

async function begin(agent, tab) {
  const a = name(agent);
  // Look and mark in the same tick, so two that start at once cannot both get through.
  while (othersOf(a, tab).length || closing.has(a)) await ready(a, tab);
  if (!busy.has(a)) busy.set(a, new Map());
  const m = busy.get(a);
  m.set(tab, (m.get(tab) || 0) + 1);
}
function end(agent, tab, cmd = {}, reply = null) {
  const a = name(agent);
  const m = busy.get(a);
  if (m) {
    if (m.get(tab) > 1) m.set(tab, m.get(tab) - 1); else m.delete(tab);
    if (!m.size) busy.delete(a);
  }
  last.set(a, Date.now());
  if (cmd.goto) holding.delete(a);
  if (reply && cmd.goto) closedIdle.delete(a);
  if (cmd.type || cmd.upload) holding.add(a);
  else if (cmd.click || cmd.press) holding.delete(a);
  if (reply && (reply.reconnect || (reply.autologin && reply.autologin.needsConfirm))) holding.add(a);
}

// Another tab of this agent is in the middle of a command → wait for it, then refuse.
async function ready(agent, tab, waitMs = 60000) {
  const a = name(agent);
  const until = Date.now() + waitMs;
  while (othersOf(a, tab).length || closing.has(a)) {
    if (Date.now() > until) {
      throw Object.assign(new Error(`one tab per agent: '${a}' is still working in tab '${othersOf(a, tab)[0] || '(closing)'}'. `
        + 'Let that finish first. Nothing was done.'), { status: 409 });
    }
    await new Promise((r) => { setTimeout(r, 200); });
  }
}

// Close this agent's given tabs. Returns how many went. `evenKept`: the person is done with those too.
async function shut(cdp, agent, ids, evenKept = false, now = Date.now()) {
  if (!ids.length) return 0;
  const a = name(agent);
  let pages = (await getJSON(`${cdp}/json/list`)).filter((t) => t.type === 'page').map((t) => t.id);
  let n = 0;
  for (const id of ids) {
    const rec = owners.get(cdp, id);
    if (!rec || name(rec.agent) !== a) continue;
    if (!evenKept && pages.includes(id) && keptNow(rec, now)) continue;
    if (rec.taken) { owners.del(cdp, id); continue; }
    if (!pages.includes(id)) { owners.del(cdp, id); continue; }
    if (pages.length <= 1) continue;
    if (await closeTarget(cdp, id)) {
      owners.del(cdp, id);
      pages = pages.filter((p) => p !== id);
      n += 1;
    }
  }
  return n;
}

// A record without keptAt (kept before 0.40.0) counts as expired: there is no time to count from.
function keptNow(rec, now = Date.now()) { return !!(rec && rec.keep && now - (rec.keptAt || 0) < KEEP_MS); }

const tabsOf = (cdp, agent) => owners.idsOf(cdp, name(agent));

// The agent says it is done. Null when another of its commands is running: that one is not cut off.
async function finish(cdp, agent, evenKept = false, now = Date.now()) {
  const a = name(agent);
  if (busy.has(a)) return null;
  closing.set(a, (closing.get(a) || 0) + 1);
  try {
    const n = await shut(cdp, a, tabsOf(cdp, a), evenKept, now);
    holding.delete(a);
    return n;
  } finally {
    if (closing.get(a) > 1) closing.set(a, closing.get(a) - 1); else closing.delete(a);
  }
}

// Called on a timer: close what has been left.
async function sweep(cdp, now = Date.now()) {
  const out = [];
  const agents = new Set(Object.values(owners.load(cdp)).map((r) => name(r.agent)));
  for (const a of agents) {
    // A kept tab whose keep ran out goes even while the agent works in another tab.
    const ran = Object.entries(owners.load(cdp)).filter(([, r]) => name(r.agent) === a && r.keep && !keptNow(r, now) && !isBusy(a, r.tab)).map(([id]) => id);
    let gone = 0;
    if (ran.length) {
      // Marked closing like finish(): a command starting on that tab now waits instead of losing it mid-way.
      closing.set(a, (closing.get(a) || 0) + 1);
      try { gone = await shut(cdp, a, ran.filter((id) => !isBusy(a, (owners.get(cdp, id) || {}).tab)), false, now); }
      finally { if (closing.get(a) > 1) closing.set(a, closing.get(a) - 1); else closing.delete(a); }
    }
    if (gone) out.push({ agent: a, closed: gone, after: KEEP_MS });
    if (busy.has(a)) continue;
    // Not heard from since this engine started → it may have left unsent text, so the longer wait.
    const limit = holding.has(a) || !last.has(a) ? HOLD_MS : IDLE_MS;
    if (now - (last.get(a) || started) < limit) continue;
    const n = await finish(cdp, a, false, now);
    if (n) { closedIdle.set(a, now); out.push({ agent: a, closed: n, after: limit }); }
  }
  return out;
}

const closedNote = (agent) => (closedIdle.has(name(agent))
  ? ` Its tab was closed after sitting unused for ${IDLE_MS / 60000} min — send 'go' again.` : '');

// How long since any agent did anything here, and whether one is at work now.
const isHolding = (agent, now = Date.now()) => holding.has(name(agent)) || (!last.has(name(agent)) && now - started < HOLD_MS);
const isBusy = (agent, tab) => !!(busy.get(name(agent)) || new Map()).get(tab);
const quietFor = (now = Date.now()) => (busy.size || closing.size ? 0 : now - Math.max(started, ...last.values()));

module.exports = { isHolding, isBusy, quietFor, begin, end, ready, shut, tabsOf, finish, sweep, closedNote, keptNow, IDLE_MS, HOLD_MS, KEEP_MS };
