// owners.js — which agent opened which tab, kept on disk, keyed by Chrome's own target id.
//
// 🔴 Why not in the page: this used to be a title prefix, window globals and a border drawn into
//    every page an agent drove. Any site could read all three (`window.__wbrowserAgent`, a title
//    of "[1-42] agent@host …") — we were announcing ourselves to the page. Measured 2026-11-30:
//    the globals are plainly listed by Object.getOwnPropertyNames(window), and keeping the stamp
//    across navigations needed an init script, which is a detectable signal of its own.
// 🔵 A target id lives as long as the tab (navigation and engine restarts included) and is never
//    reused, so this is also a better record than one a page can rewrite.
const fs = require('fs');
const path = require('path');
const os = require('os');

const fileFor = (cdpBase) => path.join(
  process.env.WBROWSER_OWNERS_DIR || path.join(os.homedir(), '.wbrowser'),
  `owners-${new URL(cdpBase).port || '80'}.json`,
);

// 🔴 Missing → empty. Unreadable → throw: reading it as empty would turn every agent tab into
//    "a person's tab" without a word, and the tab cap would stop closing anything.
function load(cdpBase) {
  let raw;
  try { raw = fs.readFileSync(fileFor(cdpBase), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try { return JSON.parse(raw); } catch {
    throw new Error(`owners: ${fileFor(cdpBase)} is not valid JSON — fix or remove it (removing it only makes agents forget which open tabs are theirs)`);
  }
}

function save(cdpBase, db) {
  const f = fileFor(cdpBase);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
}

const get = (cdpBase, id) => load(cdpBase)[id] || null;

// Synchronous load→save, so two commands in this engine cannot interleave and lose one another.
function set(cdpBase, id, rec) {
  const db = load(cdpBase);
  if (JSON.stringify(db[id]) === JSON.stringify(rec)) return;
  db[id] = rec;
  save(cdpBase, db);
}

function del(cdpBase, id) {
  const db = load(cdpBase);
  if (!(id in db)) return;
  delete db[id];
  save(cdpBase, db);
}

// Drop records of tabs Chrome no longer lists. 🔴 Never called with an empty list: that is a
// Chrome that did not answer, not one with no tabs.
function prune(cdpBase, liveIds) {
  if (!liveIds.length) return;
  const live = new Set(liveIds);
  const db = load(cdpBase);
  const gone = Object.keys(db).filter((id) => !live.has(id));
  if (!gone.length) return;
  for (const id of gone) delete db[id];
  save(cdpBase, db);
}

// Exact agent match only.
const idsOf = (cdpBase, agent) => Object.entries(load(cdpBase))
  .filter(([, r]) => r.agent === agent).map(([id]) => id);

module.exports = { fileFor, load, get, set, del, prune, idsOf };
