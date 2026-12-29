#!/usr/bin/env bash
# End-to-end check: launch a headless Chrome, drive it through /act, assert what
# came back. This is the layer the unit tests cannot reach.
#
# 🔵 It uses its own profile and its own two ports, so it never touches the browser
#    you are signed into. Nothing here logs in anywhere and nothing is left behind
#    except a throwaway profile directory — never seeded from your own Chrome profile
#    (WBROWSER_NO_PROFILE_SEED=1: a seeded profile would carry your cookies into /tmp).
# 🔴 It does NOT kill Chrome. Chrome may be a window a person is using — the demo
#    browser is closed by closing it. Only the engine, which we started, is stopped,
#    and only by the port we gave it.
#
# Usage:  bash scripts/e2e.sh          from the repo root
# Exit:   0 all checks passed, 1 a check failed, 2 could not get set up

set -u

PORT_CDP=9444
PORT_ENGINE=7984
PORT_RAW=7986          # a second engine pinned to the raw-CDP lane
PROFILE="${WBROWSER_E2E_PROFILE:-$HOME/.wbrowser-e2e}"
AGENT=e2e

PASS=0
FAIL=0

ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL %s\n     %s\n' "$1" "${2:-}"; }
die()  { printf '\n%s\n' "$1" >&2; exit 2; }

# --- act: POST one command, print the raw JSON ------------------------------
act() {
  curl -s --max-time 120 -X POST "http://127.0.0.1:$PORT_ENGINE/act" \
    -H 'Content-Type: application/json' -d "$1" 2>/dev/null
}

# --- assert: run a jq-ish check in python, since jq is not a given ----------
# $1 label   $2 json   $3 python expression over `d`, must be truthy
check() {
  local label="$1" json="$2" expr="$3"
  local out
  out=$(printf '%s' "$json" | python3 -c "
import json,sys
raw = sys.stdin.read()
try:
    d = json.loads(raw)
except Exception:
    print('not JSON: ' + raw[:120]); sys.exit(1)
try:
    v = ($expr)
except Exception as e:
    print('check raised %s: %s' % (type(e).__name__, e)); sys.exit(1)
if not v:
    print('was: ' + json.dumps(d, ensure_ascii=False)[:200]); sys.exit(1)
" 2>&1)
  if [ $? -eq 0 ]; then ok "$label"; else bad "$label" "$out"; fi
}

cleanup() {
  # 🔴 By port, never by name. `pkill -f engine.js` once matched the shell running
  #    it and killed that instead (exit 144). A port is unambiguous: we opened it.
  local pid
  pid=$(ss -ltnp 2>/dev/null | grep ":$PORT_ENGINE " | grep -oP 'pid=\K[0-9]+' | head -1)
  [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null
  pid=$(ss -ltnp 2>/dev/null | grep ":$PORT_RAW " | grep -oP 'pid=\K[0-9]+' | head -1)
  [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null
  printf '\n· Engine stopped. The headless browser on port %s is still up — close it or leave it.\n' "$PORT_CDP"
}
trap cleanup EXIT

cd "$(dirname "$0")/.." || die "cannot find the repo root"

printf '· Starting headless Chrome (profile %s, cdp %s)\n' "$PROFILE" "$PORT_CDP"
WBROWSER_PROFILE_DIR="$PROFILE" WBROWSER_CDP_PORT="$PORT_CDP" WBROWSER_HEADLESS=1 WBROWSER_LANG=ko-KR WBROWSER_NO_PROFILE_SEED=1 \
  node launch.js >/dev/null 2>&1 \
  || die "Chrome did not start. Run it by hand to see why:
    WBROWSER_PROFILE_DIR=$PROFILE WBROWSER_CDP_PORT=$PORT_CDP WBROWSER_HEADLESS=1 node launch.js"

printf '· Starting the engine on port %s\n' "$PORT_ENGINE"
STATE_D="$(mktemp -d)"
CRED_FILE="$(mktemp -u --suffix=.enc)"   # throwaway vault for the autologin check
WBROWSER_CDP_PORT="$PORT_CDP" WBROWSER_PORT="$PORT_ENGINE" WIN_AGENT="$AGENT" \
  WBROWSER_CRED_FILE="$CRED_FILE" WBROWSER_CRED_AUDIT="$(mktemp -u)" WBROWSER_IDEM_FILE="$(mktemp -u)" WBROWSER_OWNERS_DIR="$STATE_D" \
  WBROWSER_SUBMITS_DIR="$STATE_D" WBROWSER_FINGERPRINT_DIR="$STATE_D" \
  HOME="$STATE_D" node engine.js >/dev/null 2>&1 &

for _ in $(seq 1 25); do
  curl -s --max-time 2 "http://127.0.0.1:$PORT_ENGINE/health" 2>/dev/null | grep -q '"ok"' && break
  sleep 2
done
curl -s --max-time 3 "http://127.0.0.1:$PORT_ENGINE/health" 2>/dev/null | grep -q '"ok"' \
  || die "the engine never became healthy on port $PORT_ENGINE"

printf '\nchecks\n'

# --- health -----------------------------------------------------------------
H=$(curl -s --max-time 5 "http://127.0.0.1:$PORT_ENGINE/health")
check "health says the browser is attached" "$H" "d['ok'] and d['browser']"

# --- health says which build is answering ------------------------------------
# 🔴 Reported 2026-08-31: a fix was released and pulled, and it still did not work —
#    an engine started before the pull was holding the port, so old code answered.
#    Nothing printed said which build was live, so it took comparing process start
#    times by hand. "Fixed but not working" should cost one request, not a hunt.
check "health names the running build" "$H" "d.get('build')"
check "health says when it started"    "$H" "d.get('startedAt')"

# 🔴 And that `build` is what is *running*, not what is on disk. Read the file on
#    every request and an old process picks up a new version number — which is a lie
#    told at exactly the moment this field exists to prevent one. Measured on the
#    neighbouring project the same day: editing the version file made a process
#    started hours earlier report the new version.
#    So: change the file underneath a live engine and the answer must not move.
cp package.json /tmp/wb-e2e-pkg.bak
python3 - <<'PY'
import json, pathlib
p = pathlib.Path("package.json"); d = json.loads(p.read_text())
d["version"] = "9.9.9"; p.write_text(json.dumps(d, indent=2, ensure_ascii=False) + "\n")
PY
H2=$(curl -s --max-time 5 "http://127.0.0.1:$PORT_ENGINE/health")
cp /tmp/wb-e2e-pkg.bak package.json && rm -f /tmp/wb-e2e-pkg.bak
check "build reports the running code, not the file" "$H2" "'9.9.9' not in (d.get('build') or '')"

# --- goto + read ------------------------------------------------------------
R=$(act '{"goto":"https://example.com","read":true,"agent":"'"$AGENT"'"}')
check "goto example.com lands"          "$R" "d['page']['url'].startswith('https://example.com')"
# 🔵 example.com itself dropped its <h1> (seen 2026-11-30), so make the heading here.
act '{"eval":"document.body.insertAdjacentHTML(\"afterbegin\",\"<h1>WB heading</h1>\");1","agent":"'"$AGENT"'"}' >/dev/null
RH=$(act '{"read":true,"agent":"'"$AGENT"'"}')
check "read returns the heading"        "$RH" "d['page']['h1'] == 'WB heading'"
check "read returns links"              "$R" "len(d['page']['links']) > 0"
# 🔴 Nothing of ours may be visible to the page — title, globals, banner. Who drives the tab is
#    in /tabs instead.
check "the page title is the site's own" "$R" "d['page']['title'] == 'Example Domain'"
V=$(act '{"eval":"Object.getOwnPropertyNames(window).filter(function(k){return /wbrowser|playwright|__pw/i.test(k)}).length + document.querySelectorAll(\"[id*=wbrowser]\").length","agent":"'"$AGENT"'"}')
check "the page carries no trace of us"  "$V" "d.get('result') == 0"
# The detector's own script runs in the page: it fires when Runtime.enable is held open.
V=$(act '{"eval":"(function(){var n=0;var e=new Error();Object.defineProperty(e,\"name\",{get:function(){n++;return \"x\"}});console.debug(e);return n})()","agent":"'"$AGENT"'"}')
# One read is Chrome itself; a second is the DevTools agent (measured: off 1, on 2).
check "console arguments are not serialized (no Runtime.enable)" "$V" "d.get('result') == 1"
L=$(curl -s --max-time 20 "http://127.0.0.1:$PORT_ENGINE/tabs")
check "tabs says who drives it" "$L" "any((t.get('drivenBy') or '').startswith('$AGENT::') for t in d['open'])"
act '{"eval":"console.log(\"wb-e2e-log\");setTimeout(function(){throw new Error(\"wb-e2e-boom\")},0);1","agent":"'"$AGENT"'"}' >/dev/null
C=$(act '{"console":true,"errors":true,"agent":"'"$AGENT"'"}')
check "console lines are still readable"  "$C" "any('wb-e2e-log' in x['text'] for x in d['console'])"
check "uncaught errors are still readable" "$C" "any('wb-e2e-boom' in x['message'] for x in d['errors'])"

# 🔴 The reply has to say WHOSE tab it read. Tabs are keyed by (agent, tab), so two
#    callers on the default `main` are on different pages — and the answer used to say
#    `tab: "main"` to both. Reported 2026-08-31: someone compared a bare curl against
#    `wb read`, got different pages, and went looking for a client-side parser bug.
#    There was none. `wb` sends an agent name, the bare curl does not, and nothing in
#    either reply said they were different tabs.
check "the reply names the agent whose tab it read" "$R" "d.get('agent') == '$AGENT'"
U=$(act '{"read":true}')
check "and says so when no agent was given"         "$U" "d.get('agent') is None"

# 🔴 One part failing must not take the others down. Reported 2026-08-31: on a heavy
#    feed `{read:true,shot:true}` came back as {"error":"page.screenshot: Timeout"} and
#    nothing else — the page summary had already been gathered and was thrown away with
#    the exception. A collector reading three sites got zero characters from all three,
#    and the reply blamed the screenshot, which was not what the caller had asked for.
R2=$(act '{"goto":"https://example.com","read":true,"shot":true,"agent":"'"$AGENT"'"}')
check "read and shot in one call both arrive" "$R2" \
  "d.get('page') and d.get('screenshot_b64')"
check "and neither reports a failure"         "$R2" \
  "not d.get('readError') and not d.get('shotError')"

# --- read finds a real form -------------------------------------------------
R=$(act '{"goto":"https://duckduckgo.com","read":true,"agent":"'"$AGENT"'"}')
check "read lists the search field"     "$R" "any(i.get('name')=='q' for i in d['page']['inputs'])"
# 🔵 It is a textarea, not an input — which is exactly the assumption the error
#    message below exists to correct.
check "read reports the real tag"       "$R" "any(i.get('name')=='q' and i['tag']=='textarea' for i in d['page']['inputs'])"

# 🔴 read must list only what a person can actually see. Drop the visibility filter
#    and hidden inputs flood the list — the caller then aims at a box that is not on
#    screen and the click times out on something that was never broken. Measured
#    2026-08-25 on X, where an aria-hidden duplicate of the composer read as len 1
#    while the real one held 21 characters.
# 🔵 Inject a hidden field and assert read does not offer it.
act '{"eval":"var i=document.createElement(\"input\"); i.name=\"wb_hidden_probe\"; i.style.display=\"none\"; document.body.appendChild(i); \"ok\"","agent":"'"$AGENT"'"}' >/dev/null
R=$(act '{"read":true,"agent":"'"$AGENT"'"}')
check "read hides what the user cannot see" "$R" "not any(i.get('name')=='wb_hidden_probe' for i in d['page']['inputs'])"

# --- type actually types ----------------------------------------------------
act '{"type":{"selector":"textarea[name=q]","text":"hello world"},"agent":"'"$AGENT"'"}' >/dev/null
V=$(act '{"eval":"document.querySelector(\"[name=q]\").value","agent":"'"$AGENT"'"}')
check "type puts the whole string in"   "$V" "d.get('result') == 'hello world'"

# 🔴 Typing into a field that already has text must replace it, not append. Without
#    the clear step you get "hello worldsecond" and the command still reports success —
#    the caller then submits a query nobody wrote.
act '{"type":{"selector":"textarea[name=q]","text":"second"},"agent":"'"$AGENT"'"}' >/dev/null
V=$(act '{"eval":"document.querySelector(\"[name=q]\").value","agent":"'"$AGENT"'"}')
check "type replaces, does not append"  "$V" "d.get('result') == 'second'"

# 🔴 The keystrokes have to be spaced out. Sites that re-render as you type swallow
#    input that arrives all at once — that is the whole reason `type` is not `fill`.
#    Nothing about the final value shows it: set the delay to 0 and the field still
#    ends up correct, which is why mutate.sh walked past every check that read
#    `.value`. So watch the events instead.
act '{"eval":"window.__wbGaps=[];window.__wbLast=0;document.querySelector(\"[name=q]\").addEventListener(\"keydown\",function(){var t=performance.now();if(window.__wbLast)window.__wbGaps.push(t-window.__wbLast);window.__wbLast=t;});\"ok\"","agent":"'"$AGENT"'"}' >/dev/null
act '{"type":{"selector":"textarea[name=q]","text":"spaced out"},"agent":"'"$AGENT"'"}' >/dev/null
V=$(act '{"eval":"JSON.stringify(window.__wbGaps)","agent":"'"$AGENT"'"}')
#    🔴 The threshold is not "greater than zero". Measured 2026-08-31: with the delay
#       set to 0 the gaps still come out around 14ms, because each keystroke is its own
#       CDP round trip. A check at >10ms passes on the broken build. The real 25ms
#       delay lands near 30ms, so the line goes between them.
check "type spaces its keystrokes apart" "$V" \
  "(lambda g: len(g) >= 5 and sorted(g)[len(g)//2] >= 22)(__import__('json').loads(d.get('result') or '[]'))"
# 🔴 0.34.0: human spacing is mandatory — 50–150ms at random. An even beat (the old 25ms)
#    or anything under ~45ms median means some path bypassed human.js.
check "type spacing is human (median >= 45ms, uneven)" "$V" \
  "(lambda g: len(g) >= 5 and sorted(g)[len(g)//2] >= 45 and max(g) - min(g) >= 20)(__import__('json').loads(d.get('result') or '[]'))"
# 🔴 0.41.0: Hangul goes through the IME — trusted compositionstart → update
#    (ㅎ, 하, 한) → end — and every key is held down (dwell 45–110ms), not pressed in 0ms.
#    🔵 compositionend arrives with isTrusted:false on every CDP commit path tried (insertText,
#       empty insertText, next syllable) while start/update are trusted — not asserted until a
#       real Korean IME is measured to do otherwise.
act '{"eval":"var e=document.querySelector(\"[name=q]\");window.__ev=[];window.__dn={};window.__held=[];[\"compositionstart\",\"compositionupdate\",\"compositionend\"].forEach(function(k){e.addEventListener(k,function(v){window.__ev.push([k,v.data,v.isTrusted]);});});e.addEventListener(\"keydown\",function(v){window.__dn[v.key]=performance.now();});e.addEventListener(\"keyup\",function(v){if(window.__dn[v.key])window.__held.push(performance.now()-window.__dn[v.key]);});\"ok\"","agent":"'"$AGENT"'"}' >/dev/null
act '{"type":{"selector":"textarea[name=q]","text":"a한"},"agent":"'"$AGENT"'"}' >/dev/null
V=$(act '{"eval":"[document.querySelector(\"[name=q]\").value, window.__ev, window.__held]","agent":"'"$AGENT"'"}')
check "type composes Hangul through the IME and holds each key" "$V" \
  "(lambda r: r[0] == 'a한' and [x[0] for x in r[1]][:1] == ['compositionstart'] and (lambda u: u[:2] == ['ㅎ','하'] and u[-1] == '한')([x[1] for x in r[1] if x[0]=='compositionupdate']) and r[1][-1][:2] == ['compositionend','한'] and all(x[2] for x in r[1] if x[0] != 'compositionend') and min(r[2]) >= 40)(d.get('result'))"
# 🔴 The old one-shot mode must be refused out loud, not quietly accepted.
F=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -X POST "http://127.0.0.1:$PORT_ENGINE/act" \
  -H 'Content-Type: application/json' -d '{"type":{"selector":"textarea[name=q]","text":"x","fast":true},"agent":"'"$AGENT"'"}')
if [ "$F" = "400" ]; then ok "type --fast is refused (human input is mandatory)"; else bad "type --fast is refused (human input is mandatory)" "got $F"; fi

# --- a mistyped key is refused, not silently ignored -------------------------
# 🔴 Reported 2026-08-31: someone read the docs, sent {"action":"read"}, and got 200
#    with `done: []`. Nothing ran and nothing complained, so they tried three more
#    times before working out the schema. A typo that returns success is worse than
#    one that returns an error — it sends you looking at the wrong thing.
U=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -X POST "http://127.0.0.1:$PORT_ENGINE/act" \
  -H 'Content-Type: application/json' -d '{"action":"read","agent":"'"$AGENT"'"}')
if [ "$U" = "400" ]; then ok "an unknown key is refused with 400"; else bad "an unknown key is refused with 400" "got $U"; fi

U=$(curl -s --max-time 20 -X POST "http://127.0.0.1:$PORT_ENGINE/act" \
  -H 'Content-Type: application/json' -d '{"action":"read","agent":"'"$AGENT"'"}')
check "and the refusal names the key and the fix" "$U" \
  "'\"action\"' in d.get('error','') and 'read' in d.get('error','')"

# --- click, including a target below the fold -------------------------------
# 🔴 `click` had no check at all until 0.8.1 — one of eleven command branches,
#    entirely uncovered, while the suite reported 15 green. Removing the
#    scroll-into-view step left everything passing.
# 🔵 A button placed past the viewport is the case that step exists for: it is
#    perfectly clickable, just not *yet* on screen. Without the scroll, playwright
#    times out on something that was never broken.
act '{"eval":"var b=document.createElement(\"button\"); b.id=\"wb_probe_btn\"; b.textContent=\"probe\"; b.style.cssText=\"position:absolute;top:9000px;left:10px\"; b.onclick=function(){window.__wbProbe=1;}; document.body.appendChild(b); \"ok\"","agent":"'"$AGENT"'"}' >/dev/null
R=$(act '{"click":"#wb_probe_btn","agent":"'"$AGENT"'"}')
check "click reaches a target below the fold" "$R" "any('wb_probe_btn' in s for s in d.get('done',[]))"

V=$(act '{"eval":"String(window.__wbProbe)","agent":"'"$AGENT"'"}')
check "the click actually fired the handler" "$V" "d.get('result') == '1'"

# 🔵 And that it reports the element it hit, not the selector it was handed —
#    a selector matching the wrong element still "succeeds" otherwise.
# How long ago the input was — so a caller waits for the effect instead of clicking again.
check "a click says how long ago it was"      "$R" "0 <= d['sinceInputMs'] < 30000"
sleep 1
T=$(act '{"read":true,"agent":"'"$AGENT"'"}')
check "and so does the next read, longer"     "$T" "1000 <= d['sinceInputMs'] < 60000"
T=$(act "{\"goto\":\"https://example.com\",\"agent\":\"e2efresh\",\"close\":true}")
check "a page just opened carries none"       "$T" "d.get('sinceInputMs') is None"
check "click names what it hit"         "$R" "'->' in ' '.join(d.get('done',[]))"

# --- a selector that matches nothing says so --------------------------------
# 🔴 This used to surface as `locator.scrollIntoViewIfNeeded: Timeout 10000ms
#    exceeded`, which reads as a slow page and sends you to look at load times.
E=$(act '{"type":{"selector":"input[name=q]","text":"x"},"agent":"'"$AGENT"'"}')
check "a bad selector names itself"     "$E" "'input[name=q]' in (d.get('error') or '')"
check "a bad selector says nothing matched" "$E" "'nothing on this page matches' in (d.get('error') or '')"

# --- goto: a page that never finishes loading -------------------------------
# 🔴 A goto timeout does not mean the page failed. Heavy SPAs keep requests in
#    flight long past the point where the document is usable, and playwright
#    rejects on the clock. Rejecting here would throw away the rest of the
#    command — the click, the type, the read that were meant to follow.
# 🔵 The fixture is the real shape: the HTML completes, then an image request
#    hangs forever. `document.readyState` reaches interactive while the network
#    never goes idle. A page stuck at `loading` is correctly NOT recovered —
#    that one really is unusable, and the first fixture we tried made that
#    mistake (it hung a <script>, which blocks parsing).
PORT_SLOW=7985
node -e '
  const http = require("http");
  http.createServer((req, res) => {
    // Getting this fixture right took five attempts, so the reasoning stays.
    // The branch fires when goto times out and the page is still usable, so the
    // fixture has to produce BOTH. Measured 2026-08-31, all on real Chrome:
    //   hanging image / stylesheet / iframe  -> DCL fires in 30ms, goto never times out
    //   a route that returns nothing at all  -> evaluate itself blocks, and rethrowing
    //                                           is right: nothing came back
    //   body streamed, response left open    -> goto times out, evaluate works, the
    //                                           DOM is fully operable. This one.
    // NOTE: inside a single-quoted shell string. No apostrophes.
    // A route that returns a real 4xx response with a complete body. This exercises the
    // goto path where playwright HAS a response object (resp) and status >= 400 — the exact
    // branch whose result.httpStatus read was a TDZ crash (fixed 2026-09-05, idifference).
    // A local server gives resp here just like external https does.
    // Every tab asks for /favicon.ico. Left to the open-ended route below, each one holds a
    // connection forever, and at Chrome six per host later gotos stall until they time out.
    if (req.url === "/favicon.ico") { res.writeHead(404); res.end(); return; }
    if (req.url === "/secrets") { res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      res.end("<title>Secrets</title><form onsubmit=\"return false\"><input id=u value=someone><input id=p type=password value=PW_LEAK_1><input id=shownpw name=passwd type=text value=PW_LEAK_2>"
        + "<input id=o autocomplete=one-time-code value=PW_LEAK_3><input id=c name=x autocomplete=cc-number value=PW_LEAK_4><input id=empty type=password>"
        + "<div id=h></div><iframe srcdoc=\"<input type=password value=PW_LEAK_5>\"></iframe><script>h.attachShadow({mode:\"open\"}).innerHTML=\"<input type=password value=PW_LEAK_6>\"</script></form>"); return; }
    if (req.url === "/away") { res.writeHead(302, {Location: "http://localhost:" + req.socket.localPort + "/elsewhere"}); res.end(); return; }
    if (req.url === "/elsewhere") { res.writeHead(200, {"Content-Type": "text/html"}); res.end("<title>Elsewhere</title><p>moved</p>"); return; }
    // Workers: a page, its shared worker and its service worker each report the UA they send
    // (header) and the one they read (navigator.userAgent). /wua-seen hands back what arrived.
    if (req.url === "/wua") { res.writeHead(200, {"Content-Type": "text/html"});
      res.end("<title>wua</title><script>fetch(`/wua-log?page=`+encodeURIComponent(navigator.userAgent));"
        + "new SharedWorker(`/wua-shw.js`).port.start();navigator.serviceWorker.register(`/wua-sw.js?`+Date.now())</script>"); return; }
    if (req.url === "/wua-shw.js") { res.writeHead(200, {"Content-Type": "text/javascript"});
      res.end("onconnect=function(){fetch(`/wua-log?shared=`+encodeURIComponent(navigator.userAgent))}"); return; }
    if (req.url.startsWith("/wua-sw.js")) {  // a new URL each run: a fresh install, so activate fires even in a reused profile
      res.writeHead(200, {"Content-Type": "text/javascript"});
      res.end("self.addEventListener(`install`,function(){self.skipWaiting()});"
        + "self.addEventListener(`activate`,function(e){e.waitUntil(fetch(`/wua-log?sw=`+encodeURIComponent(navigator.userAgent)))})"); return; }
    if (req.url.startsWith("/wua-log?")) { const q = new URLSearchParams(req.url.slice(9)); const k = [...q.keys()][0];
      (global.wua = global.wua || []).push({k, nav: q.get(k), hdr: req.headers["user-agent"]}); res.end("ok"); return; }
    if (req.url === "/wua-seen") { res.writeHead(200, {"Content-Type": "application/json"}); res.end(JSON.stringify(global.wua || [])); return; }
    if (req.url === "/404") {
      res.writeHead(404, {"Content-Type": "text/html"});
      res.end("<!doctype html><html><head><title>Missing</title></head><body>gone</body></html>");
      return;
    }
    // 0.35.0 fixtures: a challenge page, a button far below the fold, a text field.
    if (req.url === "/captcha") {
      res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      res.end("<!doctype html><html><head><title>Check</title></head><body>"
            + "<p>자동입력 방지 문자를 입력해 주세요</p><input id=c><button id=go onclick=\"document.querySelector(`p`).textContent=`pressed`\">OK</button></body></html>");
      return;
    }
    if (req.url === "/then-captcha") {
      // The click goes through, and what comes up after it is a captcha.
      res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      res.end("<!doctype html><html><head><title>Send</title></head><body>"
            + "<button id=send onclick=\"window.sent=1;document.body.insertAdjacentHTML(`beforeend`,`<p>자동입력 방지 문자를 입력해 주세요</p>`)\">Send</button></body></html>");
      return;
    }
    if (req.url.startsWith("/compose")) {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<form id=f><textarea id=t></textarea><button id=p>Post</button></form><input type=file id=up>"
        + "<script>window.sent=0;window.keys=0;window.trusted=null;f.onsubmit=function(e){e.preventDefault();sent++};"
        + "t.onkeydown=function(){keys++};up.onchange=function(e){trusted=e.isTrusted}</script>");
    }
    if (req.url === "/then-go") {
      // The click navigates, and the page it lands on is a captcha.
      res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      res.end("<!doctype html><html><head><title>Go</title></head><body>"
            + "<button id=go2 onclick=\"setTimeout(function(){location.href=`/captcha`},300)\">Next</button></body></html>");
      return;
    }
    if (req.url === "/fields") {
      // Fields that do not take text as typed: a maxlength, one that upper-cases, and one that
      // drops the z key (key events only — text inserted without keys still gets in).
      res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
      res.end("<!doctype html><html><head><title>Fields</title></head><body>"
            + "<input id=ml maxlength=5><input id=up oninput=\"this.value=this.value.toUpperCase()\">"
            + "<input id=nz onkeydown=\"if(event.key===`z`)event.preventDefault()\">"
            + "<input id=gone oninput=\"if(this.value.length>=3)this.remove()\">"
            + "<div style=\"position:relative;width:80px\"><button id=cov>covered</button>"
            + "<div style=\"position:absolute;inset:0;background:#fff\"></div></div></body></html>");
      return;
    }
    if (req.url === "/far") {
      res.writeHead(200, {"Content-Type": "text/html"});
      res.end("<!doctype html><html><head><title>Far</title></head><body onwheel=\"window.wheels=(window.wheels||0)+1\">"
            + "<div style=\"height:3000px\">top</div><button id=far onclick=\"window.hits=(window.hits||0)+1\">far</button>"
            + "<textarea id=t></textarea><div style=\"height:400px\"></div></body></html>");
      return;
    }
    if (["/login", "/signin"].includes(req.url.split("?")[0])) {
      // A login form — a visible password field is the signal that auto-fill keys on.
      res.writeHead(200, {"Content-Type": "text/html"});
      res.end("<!doctype html><html><head><title>Sign in</title></head><body><h1>Sign in</h1>"
            + "<form><input name=\"username\" type=\"text\" placeholder=\"Email\">"
            + "<input name=\"password\" type=\"password\" placeholder=\"Password\">"
            + "<button type=\"submit\">Sign in</button></form></body></html>");
      return;
    }
    res.writeHead(200, {"Content-Type": "text/html"});
    res.write("<!doctype html><html><head><title>Slow</title></head><body>"
            + "<h1>Slow Page</h1><p>usable</p>");
    // no res.end() — the document never completes, but everything sent is live
  }).listen(process.env.PORT_SLOW || 7985, "127.0.0.1");
' PORT_SLOW="$PORT_SLOW" >/dev/null 2>&1 &
sleep 2

# 🔵 This one takes ~30s — the whole point is that goto hits its timeout.
R=$(act '{"goto":"http://127.0.0.1:'"$PORT_SLOW"'/","read":true,"agent":"'"$AGENT"'"}')
# 🔴 Assert the recovery FIRED, not just that the command came back. `'goto' in done`
#    passes either way — a page that never needed recovering says `goto <url>` too, so
#    that check scored zero against mutate.sh while looking perfectly reasonable.
#    The branch writes its own sentence; that sentence is the evidence.
check "goto recovers a page that never completes" "$R" \
  "any('still loading after 30s' in s for s in d.get('done',[]))"
check "and the recovered page is usable"          "$R" "d.get('page',{}).get('h1') == 'Slow Page'"
check "and the rest of the command still ran"     "$R" "d.get('page',{}).get('text')"

# 🔴 Silent-failure guard (reported 2026-09-05, idifference): an eval/read with a tab name that
#    was never opened used to conjure a blank tab and return about:blank with no error. A command
#    that does not navigate must refuse rather than act on a page it just made up.
E=$(act '{"eval":"location.href","agent":"'"$AGENT"'","tab":"never-opened-'"$$"'"}')
check "eval on an unopened tab errors, not silent blank" "$E" \
  "'no page for tab' in (d.get('error') or '')"
check "and the error names the tab and the fix"          "$E" \
  "\"never-opened-\" in (d.get('error') or '') and \"go\" in (d.get('error') or '')"

# 🔵 A redirect to another origin is an arrival (http → https, a login on another host).
R=$(act "{\"goto\":\"http://127.0.0.1:$PORT_SLOW/away\",\"read\":true}")
check "a goto redirected to another origin succeeds"       "$R"            "d['page']['title'] == 'Elsewhere' and not d.get('error')"

# 🔴 What a password field holds never leaves the page (Chrome fills saved logins in by itself).
R=$(act "{\"goto\":\"http://127.0.0.1:$PORT_SLOW/secrets\",\"read\":true}")
check "go and read do not show what secret fields hold"    "$R"            "'PW_LEAK' not in json.dumps(d) and d['page']['title'] == 'Secrets'"
check "they say filled or empty, and no length"            "$R"            "[(i['value'], 'length' in i) for i in d['page']['inputs'] if i['id'] in ('p','shownpw','o','c','empty')] == [('(filled)', False)]*4 + [('', False)]"
check "and an ordinary field is still shown"               "$R"            "[i['value'] for i in d['page']['inputs'] if i['id'] == 'u'] == ['someone']"
for sel in '#p' '#shownpw' '#o'; do
  check "clicking $sel does not show it"                   "$(act "{\"click\":\"$sel\"}")" "'PW_LEAK' not in json.dumps(d) and not d.get('error')"
done
R=$(act '{"eval":"[...document.querySelectorAll(\"input\")].map(i=>i.value).concat(frames[0].document.querySelector(\"input\").value, h.shadowRoot.querySelector(\"input\").value)"}')
check "eval does not either (frames and shadow roots too)" "$R"            "'PW_LEAK' not in json.dumps(d) and 'someone' in d['result'] and d['result'].count('(hidden)') == 6"
R=$(act '{"eval":"throw new Error(p.value)"}')
check "nor in an error"                                    "$R"            "'PW_LEAK' not in json.dumps(d)"
act '{"eval":"console.log(p.value)"}' >/dev/null
check "nor in the console"                                 "$(act '{"console":true}')" "'PW_LEAK' not in json.dumps(d) and 'console' in d"

# 🔴 goto to a page that returns 4xx must NOT crash and must surface the status. This goto has
#    a real response object (resp), which is the branch a TDZ used to blow up on — external
#    https had a response, local same-document did not, so it looked URL-specific (2026-09-05).
H=$(act '{"goto":"http://127.0.0.1:'"$PORT_SLOW"'/404","read":true,"agent":"'"$AGENT"'","tab":"h4"}')
check "goto with a real HTTP response does not TDZ-crash" "$H" "not d.get('error')"
check "and the 4xx status is surfaced, not swallowed"      "$H" "d.get('httpStatus') == 404"

# 🔴 A page's UA override never reached its service and shared workers: on a headless browser
#    the page said Chrome while the workers sent and read HeadlessChrome (2026-12-26). Every
#    one of them must say what the page says — header and navigator.userAgent alike.
# 🔵 Equality, not "no HeadlessChrome": where the page itself cannot be disguised (Windows
#    headless, see identity.js) all of them say it, and that is a different, known limit.
act '{"goto":"http://127.0.0.1:'"$PORT_SLOW"'/wua","wait":3000,"agent":"'"$AGENT"'","tab":"wua"}' >/dev/null
sleep 2
W=$(curl -s --max-time 5 "http://127.0.0.1:$PORT_SLOW/wua-seen")
check "service and shared workers say what the page says" "$W" \
  "sorted({e['k'] for e in d}) == ['page','shared','sw'] and len({e['nav'] for e in d} | {e['hdr'] for e in d}) == 1"

# 🔵 Auto-login: when a login form appears for a site whose credential is stored, the engine
#    fills it without a separate `wb login` call (requested 2026-09-06). Enroll a throwaway
#    credential, then just goto+read the login page and check it filled — and that the secret
#    never came back in the reply (the AI must not see it).
ORIGIN="http://127.0.0.1:$PORT_SLOW"
act '{"cred_unlock":"e2e-master-pass"}' >/dev/null 2>&1 || true
curl -s -X POST "http://127.0.0.1:$PORT_ENGINE/cred/unlock" -H 'Content-Type: application/json' -d '{"passphrase":"e2e-master-pass"}' >/dev/null
curl -s -X POST "http://127.0.0.1:$PORT_ENGINE/cred/enroll" -H 'Content-Type: application/json' -d '{"origin":"'"$ORIGIN"'","username":"e2e@example.com","password":"E2E_SECRET_PW"}' >/dev/null
A=$(act '{"goto":"'"$ORIGIN"'/login","read":true,"agent":"'"$AGENT"'","tab":"login"}')
check "a login form auto-fills when a credential is stored" "$A" "isinstance(d.get('autologin'), dict)"
check "and the stored secret never comes back in the reply" "$A" "'E2E_SECRET_PW' not in json.dumps(d)"
V=$(act '{"eval":"document.querySelector(\"input[type=password]\").value.length","agent":"'"$AGENT"'","tab":"login"}')
check "and the password field was actually filled"          "$V" "isinstance(d.get('result'), int) and d['result'] > 0"

# A fill left for confirmation was never submitted — reading the form again is not "the login
# did not take".
A2=$(act '{"read":true,"agent":"'"$AGENT"'","tab":"login"}')
check "a filled but unsubmitted login is not taken for an expired one" "$A2" "not d.get('reconnect')"
# Confirm the submit once on another login page of the site (the site's policy becomes
# "always"), then let the autofill submit by itself on /login; the form coming back after that
# is the hand-over case.
act '{"goto":"'"$ORIGIN"'/signin","noAutologin":true,"agent":"'"$AGENT"'","tab":"signin"}' >/dev/null
L=$(curl -s -X POST "http://127.0.0.1:$PORT_ENGINE/cred/login" -H 'Content-Type: application/json' \
  -d '{"origin":"'"$ORIGIN"'","agent":"'"$AGENT"'","tab":"signin","confirmSubmit":true}')
check "an explicit login with confirmSubmit submits" "$L" "d.get('submitted') is True"
L2=$(curl -s -X POST "http://127.0.0.1:$PORT_ENGINE/cred/login" -H 'Content-Type: application/json' \
  -d '{"origin":"'"$ORIGIN"'","agent":"'"$AGENT"'","tab":"signin","confirmSubmit":true}')
check "the same login page still there after it is not filled again" "$L2" "d.get('reconnect') is True and 'not filling it again' in d.get('error','')"
A3=$(act '{"goto":"'"$ORIGIN"'/login","read":true,"agent":"'"$AGENT"'","tab":"login"}')
check "the autofill submits once the site's submit was confirmed" "$A3" "(d.get('autologin') or {}).get('submitted') is True"
A4=$(act '{"read":true,"agent":"'"$AGENT"'","tab":"login"}')
check "a login form back after an autofill hands over instead of filling again" "$A4" \
  "d.get('reconnect') is True and (d.get('challenge') or {}).get('kind') == 'login-expired'"
# Back on the first login page: its own cooldown still holds (one slot per page, not per site).
B=$(act '{"goto":"'"$ORIGIN"'/signin","read":true,"agent":"'"$AGENT"'","tab":"signin"}')
check "a login bouncing between two pages is not filled again on either" "$B" \
  "d.get('reconnect') is True and (d.get('challenge') or {}).get('kind') == 'login-expired'"

# --- 0.35.0: stop for a person · wheel into view · Korean checked · idem ---------
G=$(act '{"goto":"'"$ORIGIN"'/captcha","read":true,"agent":"'"$AGENT"'","tab":"cap"}')
check "a go that only reads reports the challenge without stopping" "$G" \
  "not d.get('reconnect') and (d.get('challenge') or {}).get('stopped') is False"
C=$(act '{"goto":"'"$ORIGIN"'/captcha","click":"#go","agent":"'"$AGENT"'","tab":"cap"}')
check "a challenge page stops input with reconnect:true" "$C" \
  "d.get('reconnect') is True and not any(s.startswith('click') for s in d.get('done',[]))"
V=$(act '{"read":true,"agent":"'"$AGENT"'","tab":"cap"}')
check "and the button really was not pressed" "$V" "'pressed' not in (d.get('page') or {}).get('text','x')"
V=$(act '{"eval":"1","agent":"'"$AGENT"'","tab":"cap"}')
check "and eval does not run on it either" "$V" "'result' not in d and any('eval not run' in s for s in d.get('done',[]))"

act '{"goto":"'"$ORIGIN"'/then-captcha","agent":"'"$AGENT"'","tab":"cap"}' >/dev/null
S=$(act '{"click":"#send","idem":"e2e-send-'"$$"'","agent":"'"$AGENT"'","tab":"cap"}')
check "a captcha after a click is reported with reconnect:true" "$S" "d.get('reconnect') is True"
S2=$(act '{"click":"#send","idem":"e2e-send-'"$$"'","agent":"'"$AGENT"'","tab":"cap"}')
check "and its idem key is not freed — the click may have taken effect" "$S2" \
  "(d.get('idem') or {}).get('state') == 'unknown'"

act '{"goto":"'"$ORIGIN"'/then-go","agent":"'"$AGENT"'","tab":"cap"}' >/dev/null
N=$(act '{"click":"#go2","agent":"'"$AGENT"'","tab":"cap"}')
check "a click that navigates onto a captcha is caught on the new page" "$N" \
  "d.get('reconnect') is True and '/captcha' in ((d.get('challenge') or {}).get('url') or '')"

act '{"goto":"'"$ORIGIN"'/far","agent":"'"$AGENT"'","tab":"far"}' >/dev/null
act '{"eval":"window.wheels = 0","agent":"'"$AGENT"'","tab":"far"}' >/dev/null   # the after-goto warm-up wheels too
F=$(act '{"click":"#far","idem":"e2e-far-'"$$"'","agent":"'"$AGENT"'","tab":"far"}')
check "an off-screen button is clicked after wheeling to it" "$F" \
  "any(s.startswith('click') for s in d.get('done',[])) and not any('without the wheel' in s for s in d.get('done',[]))"
F2=$(act '{"click":"#far","idem":"e2e-far-'"$$"'","agent":"'"$AGENT"'","tab":"far"}')
check "the same idem key replays instead of clicking again" "$F2" "(d.get('idem') or {}).get('replayed') is True"
V=$(act '{"eval":"[window.hits || 0, scrollY > 1000, (window.wheels || 0) > 0]","agent":"'"$AGENT"'","tab":"far"}')
check "so the button was pressed exactly once, reached by wheel events" "$V" "d.get('result') == [1, True, True]"
KO='안녕하세요, W브라우저입니다. 한글 조합 확인!'
act '{"type":{"selector":"#t","text":"'"$KO"'"},"agent":"'"$AGENT"'","tab":"far"}' >/dev/null
V=$(act '{"eval":"document.querySelector(\"#t\").value","agent":"'"$AGENT"'","tab":"far"}')
check "Korean lands in the field exactly (NFC)" "$V" "d.get('result') == '$KO'"

act '{"goto":"'"$ORIGIN"'/fields","agent":"'"$AGENT"'","tab":"far"}' >/dev/null
T=$(act '{"type":{"selector":"#ml","text":"abcdefgh"},"agent":"'"$AGENT"'","tab":"far"}')
check "a maxlength cut is reported, not failed" "$T" "not d.get('error') and any('at most 5' in s for s in d.get('done',[]))"
T=$(act '{"type":{"selector":"#up","text":"abc"},"agent":"'"$AGENT"'","tab":"far"}')
check "a field that reformats the text is reported, not failed" "$T" "not d.get('error') and any('reformatted' in s for s in d.get('done',[]))"
T=$(act '{"type":{"selector":"#nz","text":"azb"},"agent":"'"$AGENT"'","tab":"far"}')
check "a field that lost a key is retyped without keys" "$T" "not d.get('error') and any('retyped' in s for s in d.get('done',[]))"
V=$(act '{"eval":"document.querySelector(\"#nz\").value","agent":"'"$AGENT"'","tab":"far"}')
check "and then holds exactly the text" "$V" "d.get('result') == 'azb'"
# A field that vanishes on its last key (an OTP box that submits itself) cannot be read back:
# that is a failure, not "the page reformatted it", and nothing is retyped into whatever has focus.
GN=$(act '{"goto":"'"$ORIGIN"'/fields","type":{"selector":"#gone","text":"abc"},"agent":"'"$AGENT"'","tab":"gone"}')
check "a field gone after typing fails instead of passing as reformatted" "$GN" "'could not be read back' in d.get('error','')"
# A click that never got through (the button is covered) pressed nothing — the key is free to retry.
act '{"goto":"'"$ORIGIN"'/fields","agent":"'"$AGENT"'","tab":"cov"}' >/dev/null
act '{"click":"#cov","idem":"e2e-cov-'"$$"'","agent":"'"$AGENT"'","tab":"cov"}' >/dev/null
K2=$(act '{"click":"#cov","idem":"e2e-cov-'"$$"'","agent":"'"$AGENT"'","tab":"cov"}')
check "a click that failed before pressing leaves its idem key free" "$K2" \
  "'did not finish cleanly' not in d.get('error','') and not (d.get('idem') or {}).get('replayed')"
# An eval that threw is not a finished run — it is never replayed as done.
act '{"eval":"(() => { throw new Error(\"nope\") })()","idem":"e2e-ev-'"$$"'","agent":"'"$AGENT"'","tab":"cov"}' >/dev/null
E2=$(act '{"eval":"1","idem":"e2e-ev-'"$$"'","agent":"'"$AGENT"'","tab":"cov"}')
check "a failed eval is not replayed as done" "$E2" "not (d.get('idem') or {}).get('replayed')"

# 🔵 By port, never by name.
# --- 0.38.0: eval reads only · spacing · sent once · upload · the raw lane types the same --
E=$(act '{"goto":"'"$ORIGIN"'/compose","eval":"document.querySelector(\"#p\").click()","agent":"'"$AGENT"'","tab":"co"}')
check "eval that clicks is refused before anything runs" "$E" "'eval only reads' in d.get('error','') and not d.get('done')"
act '{"goto":"'"$ORIGIN"'/compose","agent":"'"$AGENT"'","tab":"co"}' >/dev/null
act '{"type":{"selector":"#t","text":"hello there"},"agent":"'"$AGENT"'","tab":"co"}' >/dev/null
P=$(act '{"press":"Enter","agent":"'"$AGENT"'","tab":"co"}')
check "Enter in a text box is let through" "$P" "any(s == 'press Enter' for s in d.get('done',[]))"
check "and one that only made a new line is not recorded as sent" "{\"n\":$(python3 -c "import json;print(len(json.load(open('$STATE_D/submits-$PORT_CDP.json'))))")}" "d['n'] == 0"
P=$(act '{"click":"#p","agent":"'"$AGENT"'","tab":"co"}')
V=$(act '{"eval":"[window.sent, performance.now()]","agent":"'"$AGENT"'","tab":"co"}')
check "a post goes out, and not within 30s of the page opening" "$V" "d['result'][0] == 1 and d['result'][1] > 30000"
P=$(act '{"click":"#p","agent":"'"$AGENT"'","tab":"co"}')
check "the same post again is refused" "$P" "'already sent' in d.get('error','')"
P=$(act '{"click":"#p","idem":"e2e-again-'"$$"'","agent":"'"$AGENT"'","tab":"co"}')
V=$(act '{"eval":"window.sent","agent":"'"$AGENT"'","tab":"co"}')
check "a new idem key sends it again on purpose" "$V" "d['result'] == 2"
python3 -c "
import sys
s=lambda m,b: bytes([255,m])+(len(b)+2).to_bytes(2,'big')+b
open(sys.argv[1],'wb').write(b'\xff\xd8'+s(0xe1,b'Exif\0\0GPS-SECRET')+s(0xdb,bytes(65))+s(0xda,bytes(6))+b'\x01\x02\xff\xd9')" "$STATE_D/내 사진.JPG"
U=$(act '{"upload":{"selector":"#up","files":["'"$STATE_D"'/내 사진.JPG"]},"agent":"'"$AGENT"'","tab":"co"}')
check "upload says what it put in, cleaned" "$U" "(d.get('upload') or {}).get('files',[{}])[0].get('cleaned') is True"
V=$(act '{"eval":"(async () => { const f = document.querySelector(\"#up\").files[0]; return [f.name, (await f.text()).includes(\"GPS\"), window.trusted]; })()","agent":"'"$AGENT"'","tab":"co"}')
check "the page gets the file, without its metadata, as a person would choose it" "$V" "d['result'] == ['내 사진.jpg', False, True]"
U=$(act '{"upload":{"selector":"#up","files":["'"$STATE_D"'/내 사진.JPG","'"$STATE_D"'/내 사진.JPG"]},"agent":"'"$AGENT"'","tab":"co"}')
check "a second file that would replace the first is not put in, and said" "$U" "len(d['upload']['files']) == 1 and 'not put in' in d['upload']['stopped']"
U=$(act '{"upload":{"selector":"#t","files":["'"$STATE_D"'/내 사진.JPG"]},"agent":"'"$AGENT"'","tab":"co"}')
check "upload into something that is not a file input is refused" "$U" "'not a file input' in d.get('error','')"
H=$(curl -s --max-time 5 "http://127.0.0.1:$PORT_ENGINE/health")
check "health reports what the browser presents" "$H" "(d.get('machine') or {}).get('seen',{}).get('timezone')"

WBROWSER_CDP_PORT="$PORT_CDP" WBROWSER_PORT="$PORT_RAW" WBROWSER_FORCE_RAWCDP=1 WBROWSER_IDEM_FILE="$(mktemp -u)" \
  WBROWSER_OWNERS_DIR="$(mktemp -d)" WBROWSER_SUBMITS_DIR="$STATE_D" WBROWSER_FINGERPRINT_DIR="$STATE_D" HOME="$STATE_D" node engine.js >/dev/null 2>&1 &
for _ in $(seq 1 25); do curl -s --max-time 2 "http://127.0.0.1:$PORT_RAW/health" 2>/dev/null | grep -q '"ok"' && break; sleep 1; done
raw() { curl -s --max-time 120 -X POST "http://127.0.0.1:$PORT_RAW/act" -H 'Content-Type: application/json' -d "$1" 2>/dev/null; }
raw '{"goto":"'"$ORIGIN"'/compose?raw","agent":"e2eraw","newtab":true}' >/dev/null
raw '{"type":{"selector":"#t","text":"old"},"agent":"e2eraw"}' >/dev/null
T=$(raw '{"type":{"selector":"#t","text":"Hi 한글 7"},"agent":"e2eraw"}')
V=$(raw '{"eval":"[t.value, window.keys > 0]","agent":"e2eraw"}')
check "the raw lane finds the field, clears it and types with keys" "$V" "d.get('result') == ['Hi 한글 7', True]"
raw '{"eval":"var e=document.querySelector(\"#t\");window.__ev=[];window.__dn={};window.__held=[];[\"compositionstart\",\"compositionupdate\",\"compositionend\"].forEach(function(k){e.addEventListener(k,function(v){window.__ev.push([k,v.data,v.isTrusted]);});});e.addEventListener(\"keydown\",function(v){window.__dn[v.key]=performance.now();});e.addEventListener(\"keyup\",function(v){if(window.__dn[v.key])window.__held.push(performance.now()-window.__dn[v.key]);});\"ok\"","agent":"e2eraw"}' >/dev/null
raw '{"eval":"window.__codes=[];t.addEventListener(\"keydown\",function(v){if(v.key===\".\"||v.key===\"a\")window.__codes.push([v.keyCode,v.code]);});\"ok\"","agent":"e2eraw"}' >/dev/null
raw '{"type":{"selector":"#t","text":"a.한"},"agent":"e2eraw"}' >/dev/null
V=$(raw '{"eval":"window.__codes","agent":"e2eraw"}')
check "raw-lane letters (clear Ctrl+A, then a) and punctuation are real keys" "$V" "d.get('result') == [[65, 'KeyA'], [65, 'KeyA'], [190, 'Period']]"
V=$(raw '{"eval":"[t.value, window.__ev, window.__held]","agent":"e2eraw"}')
check "the raw lane composes Hangul and holds each key too" "$V" \
  "(lambda r: r[0] == 'a.한' and [x[0] for x in r[1]][:1] == ['compositionstart'] and (lambda u: u[:2] == ['ㅎ','하'] and u[-1] == '한')([x[1] for x in r[1] if x[0]=='compositionupdate']) and r[1][-1][:2] == ['compositionend','한'] and all(x[2] for x in r[1] if x[0] != 'compositionend') and min(r[2]) >= 40 and len(r[2]) >= 5)(d.get('result'))"
T=$(raw '{"click":"#p","agent":"e2eraw"}')
check "the raw lane says how long ago the click was" "$T" "0 <= d['sinceInputMs'] < 30000"
V=$(raw '{"eval":"[window.sent, performance.now() > 30000]","agent":"e2eraw"}')
check "and waits before a post like the main lane" "$V" "d.get('result') == [1, True]"
T=$(raw '{"click":"#p","agent":"e2eraw"}')
check "and refuses the same post twice" "$T" "'already sent' in d.get('error','')"
raw '{"goto":"'"$ORIGIN"'/compose?rawkeys","agent":"e2eraw"}' >/dev/null
raw '{"type":{"selector":"#t","text":"by keys"},"agent":"e2eraw"}' >/dev/null
raw '{"press":"Enter","agent":"e2eraw"}' >/dev/null
V=$(raw '{"eval":"t.value","agent":"e2eraw"}')
check "Enter on the raw lane really is Enter" "$V" "d.get('result') == 'by keys\n'"
raw '{"press":"Tab","agent":"e2eraw"}' >/dev/null
T=$(raw '{"press":"Space","agent":"e2eraw"}')
V=$(raw '{"eval":"[window.sent, performance.now() > 30000]","agent":"e2eraw"}')
check "Space on a focused Post button is paced like a click" "$V" "d.get('result') == [1, True]"
T=$(raw '{"press":"Enter","agent":"e2eraw"}')
check "and Enter on it does not send the same thing again" "$T" "'already sent' in d.get('error','')"
T=$(raw '{"upload":{"selector":"#up","files":["'"$STATE_D"'/내 사진.JPG"]},"agent":"e2eraw"}')
V=$(raw '{"eval":"up.files[0].name","agent":"e2eraw"}')
check "and uploads" "$V" "d.get('result') == '내 사진.jpg'"

slow_pid=$(ss -ltnp 2>/dev/null | grep ":$PORT_SLOW " | grep -oP 'pid=\K[0-9]+' | head -1)
[ -n "${slow_pid:-}" ] && kill "$slow_pid" 2>/dev/null

# 🔴 Put the tab back where the later checks expect it. This one bit us: adding the
#    goto checks left the browser on the slow fixture and three press checks below
#    went red — not because press broke, but because the field they type into was
#    no longer on screen. A check that navigates owes the next check a known page.
act '{"goto":"https://duckduckgo.com","agent":"'"$AGENT"'"}' >/dev/null

# --- press ------------------------------------------------------------------
R=$(act '{"press":"Escape","agent":"'"$AGENT"'"}')
check "press reports what it sent"      "$R" "any('Escape' in s for s in d.get('done',[]))"

# 🔴 Reporting is not doing. The check above passes even if the chord never reaches
#    the page — `Escape` is a named key, so it survives any normalisation bug.
#    Measured 2026-08-28 with scripts/mutate.sh: reverting the chord fix (the
#    toUpperCase that makes `Control+a` work) left this suite fully green. A test
#    that watches the log watches the log.
# 🔵 So press a chord whose effect is visible: select-all then delete. If the chord
#    is mangled, the field keeps its text and this fails.
act '{"type":{"selector":"textarea[name=q]","text":"select me"},"agent":"'"$AGENT"'"}' >/dev/null
act '{"press":"Control+a","agent":"'"$AGENT"'"}' >/dev/null
act '{"press":"Backspace","agent":"'"$AGENT"'"}' >/dev/null
V=$(act '{"eval":"document.querySelector(\"[name=q]\").value","agent":"'"$AGENT"'"}')
check "Control+a then Backspace empties the field" "$V" "d.get('result') == ''"

# 🔵 And that a lowercase chord is normalised — the actual bug from v0.5.0.
R=$(act '{"press":"Control+a","agent":"'"$AGENT"'"}')
check "a lowercase chord is normalised" "$R" "any('Control+A' in s for s in d.get('done',[]))"

V=$(act '{"eval":"navigator.language","agent":"'"$AGENT"'"}')
check "WBROWSER_LANG pins the language" "$V" "d.get('result') == 'ko-KR'"

# 🔴 `wb status` asks whoami.py for the profile; when runtime.json does not describe this
#    Chrome it reads chrome://version in a tab — and that tab was never closed (73 of 79 tabs
#    on one machine, 2026-11-13). An empty XDG_STATE_HOME forces that path.
vtabs() { curl -s "http://127.0.0.1:$PORT_CDP/json" | python3 -c "import json,sys;print(sum(t.get('url','').startswith('chrome://version') for t in json.load(sys.stdin)))"; }
B=$(vtabs)
XDG_STATE_HOME="$(mktemp -d)" WBROWSER_ENGINE="http://127.0.0.1:$PORT_ENGINE" \
  python3 whoami.py "http://127.0.0.1:$PORT_CDP" >/dev/null 2>&1
A=$(vtabs)
check "whoami closes its chrome://version tab" "{\"before\":$B,\"after\":$A}" "d['after'] == d['before']"

# --- one tab per agent, none left behind ------------------------------------
mine() { curl -s "http://127.0.0.1:$PORT_ENGINE/tabs" | python3 -c "import json,sys;print(json.dumps([t['drivenBy'] for t in json.load(sys.stdin)['open'] if (t.get('drivenBy') or '').startswith('$1::')]))"; }
act '{"goto":"https://example.com","agent":"one","tab":"a"}' >/dev/null
act '{"goto":"https://example.com","agent":"other"}' >/dev/null
act '{"goto":"https://example.com","agent":"one","tab":"b"}' >/dev/null
sleep 1
check "a second tab of the same agent replaces the first"  "$(mine one)"   "d == ['one::b']"
check "another agent's tab is left alone"                  "$(mine other)" "d == ['other::main']"
act '{"newtab":true,"goto":"https://example.com","agent":"one","tab":"b"}' >/dev/null; sleep 1
check "newtab replaces too"                                "$(mine one)"   "d == ['one::b']"
act '{"eval":"document.body.insertAdjacentHTML(\"afterbegin\",\"<a id=pop target=_blank style='\''position:fixed;top:200px;left:200px;z-index:99999;background:#fff'\'' href=https://example.com/?pop>open</a>\");1","agent":"one","tab":"b"}' >/dev/null
act '{"click":"#pop","agent":"one","tab":"b"}' >/dev/null; sleep 2
check "a page it opened is the agent's"                    "$(mine one)"   "sorted(d) == ['one::b','one::popup']"
V=$(act '{"eval":"location.search","agent":"one","tab":"popup"}')
check "and can be driven as tab 'popup'"                   "$V"            "d.get('result') == '?pop'"
act '{"goto":"https://example.com","agent":"one","tab":"b"}' >/dev/null; sleep 1
check "and goes when the agent moves on"                   "$(mine one)"   "d == ['one::b']"
( act '{"goto":"https://example.com","wait":6000,"agent":"one","tab":"b"}' > "$STATE_D/b.json" ) & sleep 1.5
act '{"goto":"https://example.com","agent":"one","tab":"c"}' >/dev/null; wait %% 2>/dev/null
check "opening waits for the agent's running command"      "$(cat "$STATE_D/b.json")" "not d.get('error') and d.get('done')"
R=$(act '{"goto":"https://example.com","eval":"document.title","close":true,"agent":"one","tab":"c"}'); sleep 1
check "close at the end answers and closes the tab"        "$R"            "d.get('result') == 'Example Domain' and any('closed 1' in s for s in d['done'])"
check "nothing of it is left"                              "$(mine one)"   "d == []"
R=$(act '{"goto":"https://example.com","read":true,"agent":"one"}')
check "and the next go just works"                         "$R"            "d.get('page') and not d.get('error')"
act '{"close":true,"agent":"one"}' >/dev/null; sleep 1
check "close on its own closes it"                         "$(mine one)"   "d == []"

# A fresh engine (6s idle) closes what was left open before it started, and what goes unused.
pid=$(ss -ltnp 2>/dev/null | grep ":$PORT_ENGINE " | grep -oP 'pid=\K[0-9]+' | head -1); kill "$pid"; sleep 3
WBROWSER_CDP_PORT="$PORT_CDP" WBROWSER_PORT="$PORT_ENGINE" WBROWSER_TAB_IDLE_MIN=0.1 WBROWSER_TAB_HOLD_MIN=0.5 WBROWSER_IDEM_FILE="$(mktemp -u)" \
  WBROWSER_OWNERS_DIR="$STATE_D" WBROWSER_SUBMITS_DIR="$STATE_D" WBROWSER_FINGERPRINT_DIR="$STATE_D" HOME="$STATE_D" node engine.js > "$STATE_D/e.log" 2>&1 &
for _ in $(seq 1 25); do curl -s --max-time 2 "http://127.0.0.1:$PORT_ENGINE/health" 2>/dev/null | grep -q '"ok"' && break; sleep 1; done
sleep 12
check "tabs left from before stay for the longer wait"     "$(mine other)" "d == ['other::main']"
act '{"goto":"https://duckduckgo.com","type":{"selector":"textarea[name=q]","text":"draft"},"agent":"drafter"}' >/dev/null
act '{"goto":"https://example.com","agent":"idler"}' >/dev/null
sleep 13
check "an unused tab is closed by itself"                  "$(mine idler)" "d == []"
R=$(act '{"read":true,"agent":"idler"}')
check "and the next command says why"                      "$R"            "'sitting unused' in d.get('error','')"
check "unsent text keeps its tab longer"                   "$(mine drafter)" "d == ['drafter::main']"
sleep 25
check "but not for ever"                                   "$(mine drafter)" "d == []"
check "tabs left from before are closed once unused"       "$(mine other)" "d == []"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
