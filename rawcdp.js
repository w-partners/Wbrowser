// rawcdp.js — a thin raw-CDP path used ONLY when playwright's connectOverCDP has gone
// half-dead (see connect() in engine.js). Reported 2026-09-04 (zalman): playwright timed
// out for hours while Chrome answered raw CDP instantly — Page.navigate, Runtime.evaluate,
// Page.captureScreenshot and Input.dispatchMouseEvent all worked. So when the playwright
// handle is dead, we can keep the agent working over a fresh raw websocket instead of
// forcing a Chrome restart.
//
// 🔴 This is deliberately thin. It does NOT replace playwright — it is the emergency lane.
//    What playwright gives that this cannot: selector→coordinate resolution, actionability
//    waiting, frame/scroll handling. So `click` here is best-effort (getBoundingClientRect
//    → dispatchMouseEvent) and fails loudly if it cannot find coordinates, rather than
//    silently clicking nothing.
'use strict';

const http = require('http');
const human = require('./human');
const secretfield = require('./secretfield');
// US-layout punctuation → [code, keyCode, shifted]. ponytail: US layout only, as playwright's lane.
const PUNCT = {};
for (const [plain, shifted, code, vk] of [[';', ':', 'Semicolon', 186], ['=', '+', 'Equal', 187], [',', '<', 'Comma', 188], ['-', '_', 'Minus', 189],
  ['.', '>', 'Period', 190], ['/', '?', 'Slash', 191], ['`', '~', 'Backquote', 192], ['[', '{', 'BracketLeft', 219],
  ['\\', '|', 'Backslash', 220], [']', '}', 'BracketRight', 221], ["'", '"', 'Quote', 222]]) {
  PUNCT[plain] = [code, vk, false]; PUNCT[shifted] = [code, vk, true];
}
[...')!@#$%^&*('].forEach((c, d) => { PUNCT[c] = [`Digit${d}`, 48 + d, true]; });
const owners = require('./owners');

function getJSON(url) {
  return new Promise((resolve, reject) => {
    // Bounded: a Chrome that accepts the connection and never answers must not hold a command for ever.
    const q = http.get(url, (r) => {
      let b = '';
      r.on('data', (c) => { b += c; });
      r.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
    q.setTimeout(15000, () => q.destroy(new Error(`Chrome did not answer ${url} within 15s`)));
  });
}

// The browser-level WebSocket, from /json/version. Target.createTarget / attachToTarget are
// browser-scoped commands (a page socket cannot open a new tab), so createTab connects here.
async function getBrowserWs(cdpBase) {
  const v = await getJSON(`${cdpBase}/json/version`);
  if (!v || !v.webSocketDebuggerUrl) throw new Error('rawcdp: no browser webSocketDebuggerUrl in /json/version');
  return v.webSocketDebuggerUrl;
}

// Close a page target by id over Chrome's HTTP endpoint (GET /json/close/<id>).
// 🔴 This works even when the tab's renderer is hung: /json/* is served by the BROWSER
//    process, not the renderer, so it answers when Page/Runtime on that tab time out.
//    Reported 2026-09-05 (idifference): a long-reused tab's renderer stopped answering
//    Page.enable/Runtime.evaluate while /json/list stayed instant; the fix is to drop that
//    one tab, not restart Chrome. Best-effort: a close that fails must not mask the real
//    error we are about to throw.
function closeTarget(cdpBase, id) {
  return new Promise((resolve) => {
    const q = http.get(`${cdpBase}/json/close/${id}`, (r) => {
      r.on('data', () => {});
      r.on('end', () => resolve(r.statusCode === 200));
    }).on('error', () => resolve(false));
    q.setTimeout(15000, () => { q.destroy(); resolve(false); });
  });
}

// Decide which page targets the fallback may attach to, honouring the agent identity.
// Pulled out as a pure function precisely because getting it wrong leaks across agents and
// there was no way to unit-test it inline. See attach() for the two lessons this balances.
//
//   match given  → EXACTLY this agent's stamped tabs. Never widened to other agents' tabs;
//                  if none are stamped for this agent, throw (attach refuses to borrow one).
//   no match     → every page (an unnamed caller has no identity to protect).
// 🔵 Ownership is owners.js (by target id), not anything the page shows or can rewrite.
function chooseCandidates(pages, match, ownedIds = []) {
  if (match == null) return pages;
  const stamped = pages.filter((t) => ownedIds.includes(t.id));
  if (!stamped.length) {
    // 🔴 Do NOT suggest "open a tab with go" here. On this fallback lane `go` routes through
    //    raw CDP too and lands right back in this same check — the guidance would loop, and a
    //    peer burned time trying it (reported 2026-09-05, whitegun). The fallback genuinely
    //    cannot open a new tab: that needs playwright, which is exactly what is down. So the
    //    only real fix is to restore playwright — restart the engine (and, if a utility-world
    //    buildup is what took it down, Chrome, with the master's OK). Say that, and nothing
    //    that cannot be done from here.
    throw new Error(
      `rawcdp: no tab stamped for '${match}'. The engine is on the raw-CDP fallback (its `
      + `playwright connection is down) and this agent has no live tab of its own to drive. `
      + `Refusing to attach to another agent's tab. On this fallback a new tab cannot be `
      + `opened (that needs playwright), so restart the engine — "wb down; wb up" — to `
      + `restore it; if it comes back on the fallback again, a utility-world buildup is `
      + `holding playwright down and only a Chrome restart clears it (get the master's OK, `
      + `it may be their window).`);
  }
  return stamped;
}

// Open a raw CDP session to one page target and run a few commands on it. Uses Node's
// built-in WebSocket (Node 18+). Every send has its own timeout so a truly dead target
// still fails fast instead of hanging.
// Runs in the page: selector → {el} or {why}. Understands text=X and :has-text("X"), else CSS.
const FIND = String(function find(sel) {
  function byText(t) {
    t = (t || '').trim(); if (!t) return null;
    var els = document.querySelectorAll('button,a,[role=button],input[type=submit],[role=link],div,span');
    for (var i = 0; i < els.length; i += 1) { var s = (els[i].innerText || els[i].value || '').trim(); if (s === t || s.indexOf(t) >= 0) return els[i]; }
    return null;
  }
  var m; var e;
  if ((m = sel.match(/^text=(.+)$/))) { e = byText(m[1].replace(/^["']|["']$/g, '')); return e ? { el: e } : { why: 'no element with text ' + m[1] }; }
  if ((m = sel.match(/:has-text\((["'])(.+?)\1\)/))) { e = byText(m[2]); return e ? { el: e } : { why: 'no element has-text ' + m[2] }; }
  try { e = document.querySelector(sel); return e ? { el: e } : { why: 'no element matches ' + sel }; } catch (err) { return { why: 'selector not supported in the raw-CDP fallback: ' + sel + ' (restart Chrome for the full engine)' }; }
});

class RawCDP {
  constructor(cdpBase) {
    this.cdpBase = cdpBase;       // e.g. http://127.0.0.1:9222
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.sessionId = null;
  }

  // Attach to a LIVE page target that belongs to THIS agent — never to another agent's tab.
  //
  // 🔴 Two separate lessons collide here, and getting one right broke the other:
  //   (1) Reported 2026-09-04 (zalman): the fallback kept picking a half-dead tab (the very
  //       tabs playwright had killed still carry our stamp), so every command timed out even
  //       though other tabs answered raw CDP in 3-9ms. Fix: probe each candidate and skip the
  //       ones that do not answer.
  //   (2) Reported 2026-09-05 (idifference): the fix for (1) had widened the candidate list to
  //       ALL pages ([...stamped, ...everyone-else]), so when this agent's own tab was slow to
  //       answer the probe, the loop fell through to a DIFFERENT agent's tab — a logged-in
  //       Threads page — and ran `eval`/`shot` there. That is a boundary leak: read-only
  //       today, but the same lane carries click/press. This tool partitions tabs by NAME, and
  //       the fallback must honour that name, not abandon it under load.
  //
  // So: when a match (the agent name) is given, ONLY that agent's stamped tabs are candidates.
  // If none of them answer, we FAIL — we do not silently borrow a stranger's tab. Only when no
  // match is given (an unnamed caller) may we consider every page.
  async attach(match) {
    const list = await getJSON(`${this.cdpBase}/json/list`);
    const pages = (Array.isArray(list) ? list : []).filter((t) => t.type === 'page');
    if (!pages.length) throw new Error('rawcdp: no page target to attach to');
    const ordered = chooseCandidates(pages, match, match == null ? [] : owners.idsOf(this.cdpBase, match));
    let lastErr = null;
    const dead = [];
    for (const t of ordered) {
      try {
        await this._connect(t.webSocketDebuggerUrl);
        // A live tab answers this in a few ms; a half-dead one never returns. Probe with a
        // tight timeout so a dead tab costs ~1.5s, not the full command budget.
        await this.send('Runtime.evaluate', { expression: '1', returnByValue: true }, 1500);
        this.target = t;
        return t;
      } catch (e) {
        lastErr = e;
        dead.push(t);          // this candidate did not answer — remember it
        this.close();          // drop this socket before trying the next candidate
      }
    }
    // Nothing answered. When these were THIS agent's own stamped tabs (match given), they are
    // hung renderers holding this agent's slot — the exact state idifference hit. Close them
    // over HTTP (the browser process answers even when the renderer does not) and tell the
    // caller to retry: the next command opens a fresh tab. We only ever close tabs stamped for
    // this agent, so a stranger's tab is never touched. Closing does nothing to a live tab we
    // simply could not reach for another reason — but a tab that failed a 1.5s `1+1` probe is
    // not one a retry would have salvaged, and leaving it holds the slot forever.
    if (match && dead.length) {
      let closed = 0;
      for (const t of dead) {
        if (t.id && await closeTarget(this.cdpBase, t.id)) closed += 1;
      }
      if (closed) {
        throw new Error(
          `rawcdp: '${match}' had ${closed} tab(s) whose renderer had stopped responding `
          + `(Page/Runtime timed out while the browser itself answered). Closed the stale `
          + `tab(s). Run the command again — it will open a fresh tab. No other agent's tab `
          + `was touched.`);
      }
    }
    // 🔴 Every candidate was this agent's own tab (when match was given) — so failing here means
    //    "your tabs are all unresponsive", never "I gave up and grabbed someone else's".
    const scope = match ? `for '${match}' (${ordered.length} stamped)` : `(${ordered.length} pages)`;
    throw new Error(`rawcdp: no live page target ${scope}; last: ${lastErr && lastErr.message}`);
  }

  _connect(wsUrl) {
    return new Promise((resolve, reject) => {
      // eslint-disable-next-line no-undef
      this.ws = new WebSocket(wsUrl);
      const to = setTimeout(() => reject(new Error('rawcdp: websocket open timeout')), 5000);
      let opened = false;
      // 🔴 A PERSISTENT error listener. Without one, an 'error' AFTER the socket opened has
      //    no handler — on Node's built-in WebSocket that surfaces as an unhandled rejection
      //    and takes the whole engine down. Reported 2026-09-04: the engine died on the
      //    request after the one that opened the socket, with no log line (it died outside
      //    every catch). This listener stays for the socket's life: before open it rejects
      //    the connect; after open it fails any pending sends instead of throwing loose.
      this.ws.addEventListener('error', () => {
        clearTimeout(to);
        if (!opened) { reject(new Error('rawcdp: websocket error')); return; }
        for (const { reject: rej } of this.pending.values()) {
          try { rej(new Error('rawcdp: websocket error after open')); } catch { /* noop */ }
        }
        this.pending.clear();
      });
      this.ws.addEventListener('open', () => { clearTimeout(to); opened = true; resolve(); });
      this.ws.addEventListener('message', (ev) => {
        let o;
        try { o = JSON.parse(ev.data); } catch { return; }
        if (o.id && this.pending.has(o.id)) {
          const { resolve: res, reject: rej } = this.pending.get(o.id);
          this.pending.delete(o.id);
          if (o.error) rej(new Error(`rawcdp: ${o.method || 'cdp'} ${o.error.message || JSON.stringify(o.error)}`));
          else res(o.result);
        }
      });
    });
  }

  send(method, params, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const id = (this.id += 1);
      this.pending.set(id, { resolve, reject });
      const msg = { id, method, params: params || {} };
      if (this.sessionId) msg.sessionId = this.sessionId;
      this.ws.send(JSON.stringify(msg));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`rawcdp: ${method} timed out`)); }
      }, timeoutMs);
    });
  }

  async evaluate(expression, returnByValue = true) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`rawcdp eval: ${r.exceptionDetails.text || 'exception'}`);
    return r.result ? r.result.value : undefined;
  }

  async goto(url) {
    await this.send('Page.enable').catch(() => {});
    await this.send('Page.navigate', { url });
    // best-effort settle: raw CDP has no actionability wait, so give the document a beat.
    await this.evaluate('new Promise(r=>{if(document.readyState==="complete")r(1);else addEventListener("load",()=>r(1),{once:true});setTimeout(()=>r(1),8000)})').catch(() => {});
    return this.evaluate('location.href');
  }

  async screenshot(fullPage) {
    let params = { format: 'png' };
    if (fullPage) {
      const m = await this.send('Page.getLayoutMetrics');
      const s = m.cssContentSize || m.contentSize;
      if (s) params = { format: 'png', clip: { x: 0, y: 0, width: Math.ceil(s.width), height: Math.ceil(s.height), scale: 1 }, captureBeyondViewport: true };
    }
    const r = await this.send('Page.captureScreenshot', params);
    return r.data;    // base64 png
  }

  async press(key) {
    // Keys with a job of their own need their code (and Enter/Space their character) — without
    // it Chrome delivers a key event that submits and types nothing.
    const CODES = { enter: ['Enter', 13, '\r'], tab: ['Tab', 9], escape: ['Escape', 27], backspace: ['Backspace', 8], delete: ['Delete', 46], space: [' ', 32, ' '], ' ': [' ', 32, ' '],
      arrowleft: ['ArrowLeft', 37], arrowup: ['ArrowUp', 38], arrowright: ['ArrowRight', 39], arrowdown: ['ArrowDown', 40], home: ['Home', 36], end: ['End', 35], pageup: ['PageUp', 33], pagedown: ['PageDown', 34] };
    const MODS = { alt: 1, control: 2, ctrl: 2, meta: 4, shift: 8 };
    const parts = key.length > 1 ? key.split('+') : [key];
    const last = parts.pop();
    let modifiers = 0;
    for (const m of parts) {
      if (!(m.toLowerCase() in MODS)) throw new Error(`rawcdp press: unknown modifier "${m}" in ${key}`);
      modifiers |= MODS[m.toLowerCase()];
    }
    const [name, code, ch] = CODES[last.toLowerCase()] || [last, /^[a-z0-9]$/i.test(last) ? last.toUpperCase().charCodeAt(0) : 0, last.length === 1 ? last : undefined];
    const text = modifiers & 7 ? undefined : ch;
    await human.sleep(human.flight());
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}), ...((modifiers & 6) && last.toLowerCase() === 'a' ? { commands: ['selectAll'] } : {}) });
    await human.sleep(human.dwell());
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, windowsVirtualKeyCode: code, modifiers });
  }

  // Best-effort click. 🔴 The selector may be playwright syntax (text=, :has-text()) that
  // raw CDP's querySelector does not understand — measured 2026-09-04 (zalman): both a
  // text= selector and a plain one threw "Uncaught" (a querySelector SyntaxError) before
  // any of the click logic ran. So we resolve the element in the page with a small helper
  // that handles the common playwright forms, then dispatch a real mouse click at its
  // centre. If the element cannot be found, or its box is zero-size, we throw a clear
  // message rather than clicking nothing or leaking a SyntaxError.
  async click(selector, onInput) {
    // The resolver runs in the page: it understands `text=X` / `:has-text("X")` /
    // `role=button[name="X"]`-ish forms by text search, and otherwise falls back to
    // querySelector. It returns a labelled result so the engine can explain a miss.
    const resolver = `(function(sel){
      var f=(${FIND})(sel); if(!f.el) return {ok:0,why:f.why};
      var r=f.el.getBoundingClientRect(); return {ok:1,box:{x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height}};
    })(${JSON.stringify(selector)})`;
    let res = await this.evaluate(resolver);
    if (!res || !res.ok) throw new Error(`rawcdp click: ${(res && res.why) || 'could not resolve ' + selector}`);
    // 🔴 Off screen → bring it in with the wheel, as a hand would (a mouse event at a
    //    coordinate outside the viewport hits nothing).
    const vp0 = await this.evaluate('({width: innerWidth, height: innerHeight})').catch(() => null);
    let note = null;
    // The box is the element's centre — inside the viewport on both axes or it is not clickable.
    const inView = (bx) => vp0 && bx && bx.y >= 0 && bx.y <= vp0.height && bx.x >= 0 && bx.x <= vp0.width;
    if (vp0 && res.box) {
      for (let i = 0; i < 30; i += 1) {
        const bx = res.box;
        if (inView(bx)) break;
        const want = bx.y - vp0.height * human.rand(0.35, 0.6);
        const dy = Math.sign(want) * Math.min(Math.abs(want), human.rand(220, 420));
        await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: vp0.width / 2, y: vp0.height / 2, deltaX: 0, deltaY: dy });
        await human.sleep(human.rand(70, 180));
        const next = await this.evaluate(resolver);
        if (!next || !next.ok || !next.box || Math.abs(next.box.y - bx.y) < 1) {
          note = 'could not bring it into view with the wheel'; break;
        }
        res = next;
      }
    }
    // 🔴 Still off screen (the wheel did not move it, or it is further than 30 turns): one
    //    programmatic scroll, as the playwright lane falls back to — and if even that leaves
    //    it outside the viewport, fail rather than click at a coordinate that hits nothing.
    if (vp0 && res.box && !inView(res.box)) {
      await this.evaluate(`(function(s){var e=document.querySelector(s); if(e) e.scrollIntoView({block:'center'});})(${JSON.stringify(selector)})`).catch(() => null);
      const again = await this.evaluate(resolver).catch(() => null);
      if (again && again.ok) res = again;
      if (!inView(res.box)) throw new Error(`rawcdp click: ${selector} could not be brought into view — not clicked`);
      note = 'scrolled into view without the wheel (the wheel did not reach it)';
    }
    const b = res.box;
    if (!b) throw new Error(`rawcdp click: resolved ${selector} but got no box`);
    if (b.w < 1 || b.h < 1) throw new Error(`rawcdp click: ${selector} has a zero-size box — playwright is needed to click it; restart Chrome`);
    const move = (x, y) => this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    const down = (x, y) => this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    const up = (x, y) => this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    // 🔵 Same curved approach as the playwright path (human.js), aimed inside the box.
    const vp = await this.evaluate('({width: innerWidth, height: innerHeight})').catch(() => ({}));
    // 🔴 This lane has no actionability check, and a random point can fall in a wrapped link's
    //    gap or under a badge. Accept a point only if the topmost element there is the one at
    //    the centre (or inside it); otherwise click the centre.
    let target = { x: b.x, y: b.y };
    for (let i = 0; i < 5; i += 1) {
      const p = human.pointIn({ x: b.x - b.w / 2, y: b.y - b.h / 2, width: b.w, height: b.h });
      const same = await this.evaluate(`(function(){var c=document.elementFromPoint(${b.x},${b.y}),h=document.elementFromPoint(${p.x},${p.y});`
        + 'return !!c&&!!h&&(c===h||c.contains(h));})()').catch(() => false);
      if (same) { target = p; break; }
    }
    if (onInput) onInput();
    await human.clickAlong(this, vp || {}, target, { move, down, up });
    return note;
  }

  // Input only to a tab a person could see (same rule as engine.js ensureVisible).
  async ensureVisible() {
    const vis = () => this.evaluate('document.visibilityState').catch(() => 'unknown');
    if (await vis() !== 'hidden') return;
    await this.send('Page.bringToFront').catch(() => {});
    await human.sleep(human.rand(150, 350));
    if (await vis() === 'hidden') {
      const err = new Error('the tab is not visible (is the window minimized?) — input to a hidden tab can be throttled or lost. Restore the window and run the command again.');
      err.status = 409;
      throw err;
    }
  }

  // 🔵 Open a NEW tab over raw CDP and attach to it. This is the one thing the fallback could
  //    not do before (it only ever attached to EXISTING tabs), which is why a fresh `go` on the
  //    fallback failed with "no tab stamped". With connectOverCDP hanging on Chrome 152 (zalman
  //    2026-09-08: playwright 1.63 ↔ Chrome 152 mismatch, raw CDP fine), raw CDP has to be a
  //    COMPLETE path, not a read-only lane — so it must be able to create the tab it drives.
  //    `Target.createTarget` makes the tab; attaching to it (flatten:true → a sessionId) lets
  //    every later send() target it. newWindow:true splits it into its own OS window (--window).
  async createTab(url, { newWindow = false } = {}) {
    const browserWs = await getBrowserWs(this.cdpBase);
    await this._connect(browserWs);                 // the BROWSER endpoint owns Target.createTarget
    const created = await this.send('Target.createTarget', { url: url || 'about:blank', newWindow: !!newWindow });
    const targetId = created && created.targetId;
    if (!targetId) throw new Error('rawcdp: Target.createTarget returned no targetId');
    const att = await this.send('Target.attachToTarget', { targetId, flatten: true });
    if (att && att.sessionId) this.sessionId = att.sessionId;
    this.target = { id: targetId, type: 'page', webSocketDebuggerUrl: browserWs };
    return targetId;
  }

  // 🔵 Type a whole string. `press` only does single keys (Enter/Tab); typing text needs this.
  //    Input.insertText delivers text without key events — faithful for plain fields. It goes
  //    one character at a time at human spacing (human.js) — always. (A site that re-renders per keystroke is the rare case
  //    playwright handled better; raw CDP trades that for working at all on Chrome 152.)
  async type(selector, text, onInput = () => {}) {
    const str = String(text == null ? '' : text);
    const sel = selector ? JSON.stringify(selector) : null;
    const EL = sel ? `((${FIND})(${sel}).el)` : 'document.activeElement';
    const st = () => this.evaluate(`(function(){var n=${EL}; if(!n) return null; var r=n.getBoundingClientRect();
      return {y:r.top+r.height/2, h:innerHeight, w:innerWidth, v:('value' in n)?n.value:(n.innerText||''), rich:!('value' in n),
        field:('value' in n)||n.isContentEditable, max:n.maxLength>0?n.maxLength:0,
        secret:(${secretfield.isSecret})(n), typo:!('value' in n)||n.tagName==='TEXTAREA'||['text','search',''].indexOf((n.getAttribute('type')||'').toLowerCase())>=0};})()`);
    let s = await st();
    if (!s || !s.field) throw Object.assign(new Error(`rawcdp type: ${sel ? `no field matches ${selector}` : 'nothing that takes text has focus'}`), { status: 422 });
    // Off screen → the wheel first, as a hand would; then focus.
    for (let i = 0; i < 30 && (s.y < 0 || s.y > s.h); i += 1) {
      const want = s.y - s.h * human.rand(0.35, 0.6);
      await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: s.w / 2, y: s.h / 2, deltaX: 0, deltaY: Math.sign(want) * Math.min(Math.abs(want), human.rand(220, 420)) });
      await human.sleep(human.rand(70, 180));
      const next = await st();
      if (!next || Math.abs(next.y - s.y) < 1) break;
      s = next;
    }
    if (sel) await this.evaluate(`${EL}.focus()`);
    onInput();
    const key = async (k, code, modifiers = 0) => {
      const name = k.length === 1 ? `Key${k.toUpperCase()}` : k;
      await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: name, windowsVirtualKeyCode: code, modifiers, ...(modifiers && k === 'a' ? { commands: ['selectAll'] } : {}) });
      await human.sleep(human.dwell());
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: name, windowsVirtualKeyCode: code, modifiers });
      await human.sleep(human.flight());
    };
    if (s.v) { await key('a', 65, 2); await key('Backspace', 8); }
    const proc = (type) => this.send('Input.dispatchKeyEvent', { type, key: 'Process', code: '', windowsVirtualKeyCode: 229 });
    await human.typeText(str, {
      // A letter, digit or space is a key on every layout; anything else has no one key and goes in as text.
      key: async (ch, hold) => {
        if (ch === 'Backspace') {
          await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
          await human.sleep(hold);
          await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        } else if (/^[a-z0-9 ]$/i.test(ch)) {
          const code = ch.toUpperCase().charCodeAt(0);
          const mod = /[A-Z]/.test(ch) ? 8 : 0;
          const name = ch === ' ' ? 'Space' : /[0-9]/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`;
          await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: name, text: ch, windowsVirtualKeyCode: code, modifiers: mod });
          await human.sleep(hold);
          await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: name, windowsVirtualKeyCode: code, modifiers: mod });
        } else if (PUNCT[ch]) {
          // Punctuation: the US-layout key that makes it (Shift held where a hand would).
          const [code, vk, shift] = PUNCT[ch];
          const mod = shift ? 8 : 0;
          await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code, text: ch, windowsVirtualKeyCode: vk, modifiers: mod });
          await human.sleep(hold);
          await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code, windowsVirtualKeyCode: vk, modifiers: mod });
        } else await this.send('Input.insertText', { text: ch });
      },
      // Hangul through the IME (composition start → update → commit), as in the main lane.
      // Not in a password field — browsers turn the IME off there.
      compose: s.secret ? null : async (t, hold) => {
        await proc('rawKeyDown');
        await this.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
        await human.sleep(hold);
        await proc('keyUp');
      },
      commit: (t) => this.send('Input.insertText', { text: t }),
    }, { typos: !!(s.typo && !s.max && !s.secret) });
    // 🔴 Read it back (same rule as the main lane): what follows must not submit the wrong text.
    const nfc = (t) => String(t).normalize('NFC').replace(/\r\n/g, '\n');
    const flat = (t) => nfc(t).replace(/\s+/g, ' ').trim();
    const got = await st();
    const want = s.max ? [...str].slice(0, s.max).join('') : str;
    const same = got && (s.rich ? (want ? flat(got.v).includes(flat(want)) : !flat(got.v)) : nfc(got.v) === nfc(want));
    // Old text that would not clear. (A placeholder drawn as text goes away by itself.)
    const left = s.rich && flat(s.v) && !flat(want).includes(flat(s.v)) && got && flat(got.v).includes(flat(s.v));
    if (!same || left) {
      throw Object.assign(new Error(`type: ${got ? 'the field does not hold what was typed' : 'the field could not be read back'}. Nothing after it in this command ran.`), { status: 422 });
    }
    return s.max && [...str].length > s.max ? `the field keeps at most ${s.max} characters — the rest was not taken` : null;
  }

  // Run pace.probe on what `selector` finds, or on the focused field when it is null.
  async probe(selector, fn) {
    if (selector == null) return this.evaluate(`(${fn})(null)`);
    return this.evaluate(`(function(){var f=(${FIND})(${JSON.stringify(selector)}); return f.el ? (${fn})(f.el) : null;})()`);
  }

  close() {
    // 🔴 Reject anything still awaiting before dropping the socket — otherwise those
    //    promises never settle and their awaiters hang forever (and an unhandled ws
    //    'error' after close could take the engine down). Measured 2026-09-04: the engine
    //    crashed a few requests into the fallback; a half-closed socket with pending sends
    //    is the likely path.
    for (const { reject } of this.pending.values()) {
      try { reject(new Error('rawcdp: connection closed')); } catch { /* noop */ }
    }
    this.pending.clear();
    try {
      if (this.ws) {
        // swallow any late 'error' so it cannot become an unhandled rejection
        this.ws.addEventListener('error', () => {});
        this.ws.close();
      }
    } catch { /* already gone */ }
    this.ws = null;
  }
}

// 🔵 getJSON is exported so /health can ask Chrome directly whether it is there, without
//    going through playwright — the one probe that stays honest when the attach is what
//    is broken (measured 2026-10-02: /json/list answered in 13ms while attach timed out).
// Hold a list of tabs WE opened (targetIds, oldest first) under `max`, making room for one more.
// 🔵 Works only from the caller's own record, never from what the pages say about themselves —
//    a page that is too busy to answer is exactly the one this has to be able to close.
//    Entries Chrome no longer lists (closed by hand, crashed) are dropped first, so they do not
//    use up the cap. Mutates `opened`; returns the ids it closed.
async function capOpened(cdpBase, opened, max) {
  const live = new Set(((await getJSON(`${cdpBase}/json/list`)) || []).map((t) => t.id));
  for (let i = opened.length - 1; i >= 0; i -= 1) {
    if (!live.has(opened[i])) opened.splice(i, 1);
  }
  const closed = [];
  const recorded = owners.load(cdpBase);
  // Tabs on record are closed by the one-tab rule; only strays are capped, so no agent's work is.
  while (opened.length >= max) {
    const i = opened.findIndex((x) => !recorded[x]);
    if (i < 0) break;
    const [id] = opened.splice(i, 1);
    if (await closeTarget(cdpBase, id)) closed.push(id);
  }
  return closed;
}

module.exports = { RawCDP, chooseCandidates, closeTarget, getJSON, capOpened };
