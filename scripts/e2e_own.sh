#!/usr/bin/env bash
# The own-browser rule end to end: two agents, two real (headless) browsers, a throwaway HOME.
# Uses browser numbers 81+ (ports 9381+/7881+), never the ones in use on this machine.
# It runs itself detached (log given as $1), so the session's own agent name is not in its process tree.
set -u
cd "$(dirname "$0")/.." || exit 2
if [ "${WB_E2E_DETACHED:-}" != 1 ]; then
  L="${1:-$(mktemp)}"; D="$PWD"; : > "$L"
  (cd / && WB_E2E_DETACHED=1 setsid -f bash "$D/scripts/e2e_own.sh" > "$L" 2>&1)
  until grep -q '^passed ' "$L"; do sleep 2; done
  cat "$L"; grep -q 'failed 0$' "$L"; exit
fi
H="$(mktemp -d)"; WB="$PWD/wb"
export HOME="$H" WBROWSER_STATE_DIR="$H/state" WBROWSER_HEADLESS=1 WBROWSER_NO_UPDATE_CHECK=1 WBROWSER_TAB_IDLE_MIN=0.3
unset WIN_AGENT AOE_INSTANCE_ID WBROWSER_BROWSER
mkdir -p "$H/state" "$H/.wbrowser" "$H/w"
echo '{"browsers":[{"num":80,"name":"old"}]}' > "$H/state/browsers.json"
echo '{"ownBrowser":true,"browserIdleMin":0.5,"shared":{"still":"2999-01-01","late":"2000-01-01"}}' > "$H/.wbrowser/policy.json"
PASS=0; FAIL=0
ok() { if eval "$2"; then PASS=$((PASS+1)); echo "  ok   $1"; else FAIL=$((FAIL+1)); echo "  FAIL $1"; echo "       ${O:-}" | head -3; fi; }
port_pid() { ss -ltnp 2>/dev/null | grep ":$1 " | grep -oP 'pid=\K[0-9]+' | head -1; }
trap 'for p in 7881 7882 7899; do x=$(port_pid $p); [ -n "$x" ] && kill "$x"; done
for p in 9381 9382; do node -e "fetch(\"http://127.0.0.1:$p/json/version\").then(r=>r.json()).then(v=>{const w=new WebSocket(v.webSocketDebuggerUrl);w.onopen=()=>w.send(JSON.stringify({id:1,method:\"Browser.close\"}));w.onmessage=()=>process.exit()}).catch(()=>{})" ; done' EXIT
W() { (cd "$H/w" && timeout 120 "$WB" "$@" 2>&1); }
act() { curl -s --max-time 60 -X POST "http://127.0.0.1:$1/act" -H 'Content-Type: application/json' -d "$2"; }

O=$(W go https://example.com);                       ok "an unnamed agent is refused" 'grep -q "nobody in particular" <<<"$O"'
O=$(W --agent alpha go https://example.com);         ok "a first command makes and starts the agent's own browser" 'grep -q "Browser 81 .alpha." <<<"$O" && grep -q "Example Domain" <<<"$O"'
O=$(W --agent beta go https://example.com);          ok "another agent gets another one" 'grep -q "Browser 82 .beta." <<<"$O"'
O=$(W --agent alpha eval 'document.cookie="who=alpha; max-age=9999; path=/"; localStorage.setItem("who","alpha"); document.cookie')
ok "alpha signs in" 'grep -q who=alpha <<<"$O"'
O=$(W --agent beta eval '[document.cookie, localStorage.getItem("who")].join("|")'); ok "beta sees none of it" '! grep -q alpha <<<"$(grep -v agent <<<"$O")"'
O=$(W --agent alpha eval 'document.cookie');         ok "alpha is in the same browser the next time" 'grep -q who=alpha <<<"$O"'
O=$(W --agent beta -b alpha eval 1);                 ok "beta cannot use alpha's (wb)" 'grep -q "belongs to .alpha." <<<"$O"'
O=$(act 7881 '{"eval":"1","agent":"beta"}');         ok "beta cannot use alpha's (straight at the engine)" 'grep -q "belongs to .alpha." <<<"$O"'
O=$(act 7881 '{"eval":"1"}');                        ok "no name, no answer" 'grep -q "nobody in particular" <<<"$O"'
O=$(curl -s http://127.0.0.1:7881/session);          ok "the login export is refused too" 'grep -q "nobody in particular" <<<"$O"'
O=$(W --agent beta -b 1 go https://example.com);     ok "the shared browser is refused (wb)" 'grep -q "not for agents on this machine" <<<"$O"'
O=$(W --agent beta new extra);                       ok "a second browser is refused" 'grep -q "one browser here" <<<"$O"'
O=$(W --agent beta -b 80 eval 1);                    ok "one with no owner is not free to take" 'grep -q "has no owner" <<<"$O"'
O=$(W --agent beta -b 1 down);                       ok "nor may it stop the shared one's engine" 'grep -q "not for agents on this machine" <<<"$O"'
O=$(curl -s http://127.0.0.1:7881/tabs);             ok "the tab list is refused without a name" 'grep -q "nobody in particular" <<<"$O"'
O=$(W --agent alpha tabs);                           ok "and given to its owner" 'grep -q "alpha::main" <<<"$O"'
O=$(W --agent beta -b alpha --asked "탭 보여줘" tabs); ok "or when the user asked" 'grep -q "alpha::main" <<<"$O" && grep -q "탭 보여줘" "$H/.wbrowser/asked.log"'
O=$(cd "$H" && python3 -c "
import subprocess,sys
from concurrent.futures import ThreadPoolExecutor as T
r=list(T(8).map(lambda i: subprocess.run([sys.executable,'$(dirname "$WB")/browsers.py','own','many%d'%i],capture_output=True,text=True).stdout.split('\t')[0],range(8)))
print(len(set(r)))");                                ok "eight agents at once get eight browsers" '[ "$O" = 8 ]'
O=$(mkdir -p "$H/AGENT/gamma" && cd "$H/AGENT/gamma" && timeout 60 "$WB" --agent alpha eval 1 2>&1)
ok "a session with a name cannot pass as another" 'grep -q "You are .gamma." <<<"$O"'
WBROWSER_PORT=7899 WBROWSER_CDP_PORT=9381 node engine.js >/dev/null 2>&1 & sleep 4
O=$(act 7899 '{"eval":"1","agent":"alpha"}');        ok "an engine started as browser 1 refuses" 'grep -q "shared browser is not for agents" <<<"$O"'
O=$(act 7899 '{"eval":"1","agent":"late"}');         ok "an exception that ended is refused" 'grep -q "ended 2000-01-01" <<<"$O"'
O=$(act 7899 '{"eval":"1","agent":"toString"}');  ok "an odd name opens nothing" 'grep -q "shared browser is not" <<<"$O"'
O=$(act 7899 '{"eval":"1","agent":"still"}');        ok "one that has not is not" '! grep -q "shared browser" <<<"$O"'
O=$(act 7881 '{"tab":"main","eval":"2+2","agent":"beta","asked":"use alpha for this one"}')
ok "the user's words let it through, and are written down" '! grep -q "belongs to" <<<"$O" && grep -q "use alpha for this one" "$H/.wbrowser/asked.log"'
O=$(W --agent beta --asked -b 1 go https://example.com); ok "--asked without words is refused" 'grep -q "needs what the user said" <<<"$O"'
O=$(W --agent alpha --keep "leave it open" go https://example.com/?kept); ok "--keep is recorded" 'grep -q "leave it open" "$H/.wbrowser/owners-9381.json"'
O=$(W --agent alpha close);                          ok "a kept tab survives close" 'curl -s http://127.0.0.1:9381/json/list | grep -q "?kept"'
echo "  … waiting for the idle close"; sleep 100
ok "an unused browser is closed, engine too" '[ -z "$(port_pid 7882)" ] && ! curl -s --max-time 3 http://127.0.0.1:9382/json/version | grep -q Browser'
ok "one with a kept tab is not" '[ -n "$(port_pid 7881)" ]'
O=$(W --agent alpha close --kept);                   ok "close --kept closes it" '! curl -s http://127.0.0.1:9381/json/list | grep -q "?kept"'
O=$(W --agent beta go https://example.com);          ok "and it comes back by itself, same browser" 'grep -q "Browser 82 .beta." <<<"$O" && grep -q "Example Domain" <<<"$O"'
echo '{"ownBrowser":"true"}' > "$H/.wbrowser/policy.json"
O=$(W --agent alpha read);                           ok "a rule written wrong is not no rule" 'grep -q "must be true or false" <<<"$O"'
echo '{"ownBrowser":tru' > "$H/.wbrowser/policy.json"
O=$(W --agent alpha read);                           ok "a broken rule file stops everything (wb)" 'grep -q "could not be read" <<<"$O"'
O=$(act 7882 '{"eval":"1","agent":"beta"}');         ok "and at the engine" 'grep -q "not valid JSON" <<<"$O"'
echo; echo "passed $PASS, failed $FAIL"; [ "$FAIL" = 0 ]
