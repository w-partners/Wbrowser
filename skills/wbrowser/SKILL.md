---
name: wbrowser
description: Use when a task needs a browser that is already signed in — reading a dashboard, checking a web app, filling a form, taking a screenshot of a real page, or debugging a site's console. Drives a real Chrome window the user signed into by hand, so no re-login and no API keys. Do not guess selectors; run `wb read` first and use what it reports.
---

# wbrowser — drive a Chrome the user is signed into

The user signed into a real Chrome window once, by hand. You drive **that window**,
so anything behind a login is reachable without credentials.

🔴 **You never type a password/card/ID by value** — the user stores it once and the engine fills
it (`wb login`; the AI never sees the value). But an **email or username is fine to type** into a
form; only passwords, card numbers and national IDs go through the store-and-fill path.

### `since last input` — do not click twice

`read`, `click`, `press`, `shot` say how long ago the last input on that page was (`sinceInputMs` over HTTP).
If the effect is not visible yet, **do not repeat the input**: `read` again until at least 1 second has passed.
Repeat only after that, or when the page shows it failed. An early second click often undoes the first or runs it twice.

## Before anything else

```bash
wb status
```

| Output | Meaning | What to do |
|---|---|---|
| `✅ Chrome · ✅ Engine · ✅ N cookies` | Ready | Work |
| `❌ Chrome` or `❌ Engine` | Not running | `wb up` |
| `🔵 No logins yet` | Empty window | 🔴 **Stop. Ask the user to sign in.** |

🔴 On the last one, do not proceed. Driving an empty window and reporting success is
a real failure mode — it has happened.

## The loop

```bash
wb go <url>          # open, and print what is on the page
wb read              # what is on screen right now
wb click '<sel>'
wb type '<sel>' '<text>'
wb press Enter
wb shot /tmp/x.png   # screenshot — you can then read the image
wb video             # the video on this page → frame JPEGs you can Read
wb video <url> --frames 12   # or one you have not opened
wb collect <url> --count 100 --days 30   # a timeline as JSON (X)
```

### 🔵 To analyse a timeline, use `wb collect` — not `read`

"Gather a month of this account and tell me what worked" is not a `read` job. `read` gives
you words; it does not give you anything you can sort or count.

```bash
wb collect https://x.com/someone --count 100 --days 30
#  → a JSON path plus a 3-post preview. Per post: permalink, author, timestamp,
#    text, metrics, media.
```

🔵 **The metrics are exact** — `2587` from the aria-label, not `2.5K` from the button.
🔵 It scrolls to gather and **dedupes by post id** (X re-renders the same posts as you go).
🔴 Do not dump the posts into your reply — 100 posts is 100 posts of context. Read the file.

**Supported: X · Reddit · Threads · Hacker News · Instagram.** Any other site is refused by
name, with the supported list — never a quietly empty result.

| | metrics | exact? |
|---|---|---|
| X | likes, reposts, views, bookmarks | yes |
| Reddit | score, comments, upvote ratio | yes |
| Hacker News | score, comments (+exact timestamp) | yes |
| Threads | likes, replies, reposts, quotes | 🔴 **rounded** |
| Instagram | 🔴 **none** — links and captions only | — |

🔴 **Instagram's grid has no metrics and no dates** — they exist only inside an opened post.
Every collected row therefore carries `metricsUnavailable` explaining that. Do not read the
empty metrics as "this account gets no engagement": **nothing was measured.**
🔴 `--days` on Instagram is **refused, not applied** — `wb collect` prints a red line saying
so. With no dates on the page there is nothing to filter by.

🔴 **Never report a Threads count as exact.** The card shows `4.8천` / `2.6K` and no exact
number exists on the page. Such posts carry `countsApprox: true` — when you see it, say
"about". Without it, the number is measured.
🔵 Threads drops all four counts when it cannot read all four — missing beats mislabelled.

### 🔴 A page with video or audio is analysed on its own (v0.43.0)

`go`/`read` start it behind the reply and print the line that waits for it. Run that line before you
say what the page is about — text alone is half the page:

```bash
wb go https://youtube.com/watch?v=…     # "🎬 … it is being watched and listened to now"
wb video 'https://youtube.com/watch?v=…'  # frames to Read + what is said + what is heard
```
🔵 Use the printed address: a player moves on to the next clip by itself.
🔵 Audio-only pages too. Over 10 minutes or of unknown length, live, feeds, profiles and a 4th clip while 3 wait are not started on their own — `wb video` does them.
🔴 Heard labels (`Music 80%`) are a model's guess from up to 21s (start, middle, end). Report them as such.

### 🔴 Never answer "I can't see the video" — `wb video` exists

If a post holds a video, reading the text and stopping is reading **half the post**.
`wb read` reports it under `media` (duration, size, whether the source is a blob);
`wb video` shows you what is inside it:

```bash
wb video --frames 12     # prints frame paths — Read them to see the video
```

🔵 A `blob:` src is fine. You cannot fetch that URL, but `wb video` hands the **page**
URL to yt-dlp, which resolves the real stream (X, YouTube, Reddit and most sites).
🔴 Do not try to download the `blob:` URL. It cannot work.
🔵 It makes no Chrome call, so it still works on the raw-CDP fallback.
🔵 **You get what was said too — no API key.** Transcription runs locally via
faster-whisper (19s of speech in 1.3s on CPU; the audio never leaves the machine):
```bash
wb video <url>                      # frames + transcript
wb video <url> --whisper large-v3   # slower, better on accents and noise
wb video <url> --no-transcript      # frames only
```
🔴 Never answer "speech needs an API key" — it is not true here.
🔵 A clip with no speech returns `no speech detected`. That is an answer, not a failure.
🔵 If `faster-whisper` is genuinely missing, the frames still come back and the message
names the one-line install.

### 🔴 Do not guess selectors

`wb read` reports the page's **actual** inputs and buttons with selectors:

```
inputs(1):
  - #searchbox_input  (Search the web)
buttons(3): Search, Sign in, Settings
```

Use what it printed. Guessing `input[name=q]` for a search box has failed here — the
element was a `textarea`, and `read` had said so.

## Forms

`wb type` sends **real keystrokes**, so React and similar frameworks see the same events
they would from a person. No native-setter trick is needed — just type.

```bash
wb type '<selector>' 'the text'
```

🔵 **Check what landed.** `wb read` now prints each field's current contents
(`= 'text'` or `(empty)`), so verifying is one command, not a hand-written `eval`.

🔴 **Input is always human-paced — there is no off switch.** Clicks travel a curved path and are held briefly;
each key is held 45–110ms and keys are 35–145ms apart (log-normal), with pauses after punctuation and between paragraphs, Hangul composed through the IME, and the odd backspaced slip — long text is never sped up; `go` is followed by a small pointer drift and scroll. So
a click takes about half a second and 100 latin characters take about 15–20 seconds and 100 Hangul characters 45+ (the client limit grows with the text) — that is
expected, not a hang. A `go` to an `m.` host presents the tab as a phone; other hosts turn
it back. Outbound IP comes from `WBROWSER_PROXY` if set at Chrome start (`wb status` shows
it). `type --fast` and a fixed `delay` are refused with 400; send the command without them.
`type` checks the field afterwards (Hangul included); a 422 means it still did not hold the
text after one retype — read the field, do not just resend. Off-screen elements are reached
with the wheel; a minimized window is refused with 409 (restore it).

🔴 **`reconnect: true` means stop.** A captcha, a second-factor code or a block notice is
on screen; nothing more was clicked or typed. Tell the person and wait until they have
finished it in that tab. Do not try to solve it, do not log in again, do not retry in a
loop — that is how accounts get locked. `challenge.kind: "login-expired"` is the same: the
login form came back after an automatic login.

🔴 **`eval` only reads (0.38.0).** Code that clicks, sets a field or submits is refused with 400 — use
`click`, `type`, `press`, `upload`. For a `<select>`, click it and `press` ArrowDown/Enter.

🔵 **Paced, always.** 0.8–2.5s between input steps on a page; a post/message/payment goes out no sooner
than 30–45s after the page loaded (the command waits — do not resend); the same content on the same page
within 10 minutes is refused with 409: look whether it went through, and only then repeat it with a new
`--idem` key. 429 means the site's daily limit (`WBROWSER_DAILY_SUBMITS`, 100).

🔴 **Posts are spaced, write pages are reached by clicking (0.40.0).** A post (300+ characters sent) on
one site waits 10–15 min after the last one there, whatever the text — 429 says when; wait, do not
reword. `go` straight to a write page (Naver blog `PostWriteForm`/`postwrite`, cafe write, Tistory
`/manage/newpost`, Brunch `/write`) is refused: open the site and click its Write button. A browser
drawing in software (headless / SwiftShader) cannot post. `--keep` now lasts 60 min, then the tab closes.

🔵 **`wb upload '<input[type=file]>' photo.jpg`** — one file at a time, photo metadata removed from a copy.
HEIC/AVIF/TIFF are refused (convert first); video and other files go in as they are.

🔵 **`--idem <key>` for anything that must happen once** (a post, an order, a message):
`wb --idem post-2026-11-16-1 click '#submit'`. Resent after a timeout, it returns the first
reply instead of clicking again. A 409 saying the result is unknown means check the site by
hand; if it did not happen, `POST /idem/forget {"key": …}` and send again. It works with
go, read, click, type, press, upload, console, errors, network, eval, collect and video; on other
commands (`login`, `take`, `shot`, …) the CLI refuses it rather than ignore it.

## 🔴 Before anything irreversible

Submit, pay, delete, send:

1. **Read back every value you entered** and show the user
2. Wait for them to say go
3. Then click, and report what actually happened

🔵 Real case: filling ten booking rows, rows 2–10 had empty name and phone fields.
Pressing submit would have created nine nameless bookings. Reading the rows first
caught it.

## Repeating an action — count, don't spray

```bash
# 🔴 Wrong: eight presses in a row produced forty rows
for i in $(seq 1 8); do wb press Enter; done

# ✅ Right: press once, count, stop when you reach the target
for i in $(seq 1 12); do
  n=$(current_count)
  [ "$n" -ge 10 ] && break
  wb press Enter; sleep 0.6
done
```

### 🔴 When playwright cannot pair with your Chrome — `WBROWSER_FORCE_RAWCDP=1`

Chrome sometimes moves ahead of playwright. Measured 2026-10-01: playwright 1.63.0 (the
latest; it bundles Chrome 153) against Chrome 154 — `connectOverCDP` failed even at **120s**
while raw CDP opened a tab and rendered the page in **6s**. There is no newer playwright.

🔵 Symptoms: commands succeed intermittently, blank pages (`len=0`) appear among good ones,
   and the log repeats `connectOverCDP timed out but raw CDP is up`.
🔴 **Do not restart Chrome.** It answers raw CDP in 16-62ms — it is not the broken part.

```bash
wb down
WBROWSER_FORCE_RAWCDP=1 node engine.js &   # start in the lane that works
```
This removes the ~24s every request spent discovering playwright was down. Measured: collection
went from 1 success in 5 to **3 in 3**.
🔵 The raw lane is narrower (click is coordinate-based). Unset the variable once playwright and
Chrome pair again.

## Debugging a page

```bash
wb console          # console output + uncaught exceptions
wb console 'error'  # filter by regex
wb network          # failed requests (404, CORS)
wb logs             # engine log
```

🔵 `pageerror` (uncaught exceptions) never reaches `console.error`. `wb console`
returns both.

### When `read` times out but the page is fine

🔵 **First, since v0.17.1, try the command again.** A half-dead browser socket (the websocket
went one-way dead — common across a network boundary; the symptom is "the first `go` works, then
every command times out") now heals itself: the engine notices, reconnects once on a fresh socket,
and the message says so ("Reconnected automatically … just run the command again"). You restart
nothing. Only if a **retry** still times out is it the case below.

If `read` times out and the message says Chrome answers raw CDP instantly, the page is
not the problem — playwright cannot reach its execution context. **First restart the
engine — `wb down && wb up`.** The stale connection often lives in the engine's playwright
client, not Chrome, and an engine restart is light and touches nobody else's tabs (measured
2026-09-04: restarting Chrome left the symptom; `wb down && wb up` cleared it). **Only if
that does not clear it, restart Chrome** — heavier, because it closes open windows that may
be the master's or another agent's, so get the master's OK first: *utility worlds* from
earlier connections can build up inside Chrome (one per frame per connection, held until
Chrome restarts) and only a Chrome restart clears those. Do not retry either way — each
attempt adds another world. This piles up fastest from repeated reconnects (many restart
cycles, or `kill -9` on the engine), not from normal use.

🔵 **Closing Chrome on WSL:** `wb` never kills Chrome itself (it may be a window you're using).
When you do need to restart it, `powershell.exe`/`taskkill` may not be on the path if WSL interop
isn't configured (reported 2026-09-05). The portable way is the CDP browser endpoint, which works
wherever the debugging port does: open a websocket to the `webSocketDebuggerUrl` from
`curl http://127.0.0.1:9222/json/version` and send `{"id":1,"method":"Browser.close"}`. Then
`wb up` starts a fresh Chrome (and clears the utility-world buildup).
🔴 `Browser.close` closes the **whole** Chrome, not one tab — so it ends every tab in it,
including ones **other agents** are using (not just your own). Check `wb tabs` first: if a tab
belongs to someone else, don't restart Chrome for your own sake — wait until it's clear, ask
them, or let the master restart it. A stuck URL of yours is not worth cutting off another
agent's work (reported 2026-09-05: an agent correctly held off for exactly this reason).

**Which layer is it?** These look alike from the outside but want different fixes. You do
not need to hand-write raw CDP — `wb status` already probes CDP and the engine, so read it
together with a `wb read`: `❌ Chrome`/`❌ Engine` → layer 1; `✅ Chrome` but you cannot
operate → not layer 2; everything green in `wb status` but `wb read` times out → layer 3.
The order and the layers (method from a peer's field notes, 2026-09-04):

1. **Is anything listening?** `curl` to the engine or CDP port refused instantly (HTTP 000,
   a few ms) means the port is not held — Chrome or the engine is gone, not stuck. Fast and
   unambiguous. 🔴 Judge engine liveness by `/health` (the port), **not** `pgrep engine.js`:
   the process can be alive while holding no port (measured — a live PID answering nothing).
   🔴 **HTTP 000 is two different things**: an *instant* refusal (0–6ms — no socket, waiting
   won't change it) vs a *timeout* (a slow engine cut off — raise `WB_HEALTH_TIMEOUT` and
   measure once more before calling it dead; a 10.9s /health has been misread as dead).
   🔵 **A special case: the port is held (a live PID) but `/health` never answers, even for
   30s+.** That is not "slow" — the engine is *stuck* attaching, because `connectOverCDP`
   hangs replaying stale execution contexts (its own timeout does not cover that phase). Since
   0.13.10 the engine bounds this itself and turns it into a named error (utility-world
   buildup — restart Chrome, with the master's OK); before, it just sat silent. Raise
   `WBROWSER_CONNECT_TIMEOUT` if 30s is genuinely too short for your box, but a multi-minute
   hang means buildup, not slowness.
2. **Does raw CDP answer?** If `/json/version` does not respond, the fault is in Chrome
   (utility-world buildup) — only a Chrome restart clears it.
3. **Does raw CDP answer but playwright does not?** Then it is the *engine's* connection —
   an engine restart (`wb down && wb up`) can clear it without touching Chrome. This is also
   the case the raw-CDP fallback covers: if the fallback works, you are in this layer.
   🔴 **`/health` returning `ok` does NOT rule this out.** `/health` answers "is the engine
   process alive", by design — it does not check that playwright can attach. In a half-dead
   state the engine is fine and says so while its playwright client is dead (see the
   "was healthy and said so; it was holding a dead tab" note in engine.js). So do not close
   on a green `/health` — layer 3 sits behind it.

🔵 On WSL with Chrome running on the Windows side, a tab pointed at `127.0.0.1:<port>`
resolves to Windows itself and can hang loading forever; while that tab is open, engine
calls slow down. Close the tab, or use the machine's real/Tailscale address instead of
loopback.

🔵 If playwright's connection goes half-dead (it times out while Chrome still answers raw
CDP), the engine falls back to a **raw-CDP lane** so you keep working — `go`/`read`/`eval`/
`shot`/`press` still run (responses are marked `via: "rawcdp"`). It is a reduced lane:
`click` is best-effort by coordinate and fails loudly rather than clicking nothing, and
opening tabs/windows needs a Chrome restart. Restart Chrome (`wb up`) to restore the full
engine when you can.

🔴 On that fallback lane, a command only ever touches **your own** tabs. If your agent has no
live tab of its own, the fallback **refuses** with `no tab stamped for '<agent>' … refusing
to attach to another agent's tab` — it will not borrow a stranger's tab, even the only live
one. (Before 0.13.8 it could, under load: a slow own-tab made `eval`/`shot` fall through to
another agent's logged-in page. Fixed.) If you hit that refusal, **restart the engine**
(`wb down; wb up`) — that is the only fix from here. Do **not** try to `go` your way out of it:
on the fallback, `go` needs a stamped tab too and just reprints the same refusal (a loop). If
the engine comes back still on the fallback, a utility-world buildup is holding playwright down
and only a Chrome restart clears it (get the master's OK).

🔵 If your own tab's **renderer** has hung (its `Page`/`Runtime` time out while `/json/list`
still answers — a long-reused tab can reach this), the fallback **closes that tab for you** and
says so: `'<agent>' had N tab(s) whose renderer had stopped responding … closed the stale
tab(s). Run the command again`. Just re-run — it opens a fresh tab. No Chrome restart needed,
and only your own tabs are ever closed. (0.13.9)

## Tabs

```bash
wb tabs      # every tab, and who is driving it
wb take 3    # the user hands you a tab they were working in
wb release   # give it back, and drop its record
wb close     # close only the tabs you opened
```

🔵 You work in **your own tab** — you never inherit the one the user is reading, and
you never pull the window to the front. `wb tabs` shows who drives each
tab; nothing is written into the page.

🔴 **One tab. Close it when the work is done.** Opening another tab closes yours; a command in a second
tab waits for the first. Put `--close` on your last command (or run `wb close`). Unused for 5 minutes
it is closed for you (60 when text is typed and not sent, or a person is needed), and the next command says
so — send `go` again. Tabs a person opened or handed over are never touched.
Only when the user asked for a tab to stay: `wb --keep "<what they said>" go <url>`; `wb close --kept` ends it.

🔴 The flip side, and be honest about it if asked: **moving the mouse does not pause
you.** You are not yielding the tab, you simply never shared one.

### Tab names

`--tab <name>` names your one tab (default `main`). 🔴 Use the SAME name on the `go` and on every later
command for that page: a mismatch is refused with `no page for tab … send 'go' first`. A page your tab
opens itself is `--tab popup`. To compare two pages, read one, then the other.

### Which agent you run as (and why `wb shot` sometimes saved the wrong tab)

Every command runs *as an agent*, and each agent gets its **own** tabs — `wb shot`
captures the tab belonging to the agent the command runs as, never "whatever tab is on
top". The name is derived automatically (from the working directory, then the process
tree). If that derivation cannot find it, the name falls back to `agent@<you>` — and
then a `go` and a later `shot` can land on *different* identities' tabs, so the
screenshot is of a page you never navigated to (in the field: another agent's logged-in
page saved to your disk).

Force the identity when the auto-derivation is wrong:

```bash
wb go https://A --agent my-agent      # run this (and its tab) as 'my-agent'
wb shot out.png --agent my-agent      # screenshot my-agent's tab, not a guess
```

🔴 `--agent` is a real flag (added because it used to be silently swallowed — it looked
like it worked and did nothing). Unknown flags now **fail loudly** instead of being
dropped: `wb shot out.png --typo` says so rather than screenshotting the wrong tab.
`--account`, `--tab`, `--agent`, `--browser` work on any command; `--window` is for `go`.

## Several accounts

```bash
wb windows                                  # open profiles
wb -a work@example.com go https://mail...   # drive a specific one
```

🔴 Naming an account that is not open **fails**. It does not pick a lookalike —
sending mail from the wrong account is worse than an error.

## Logging in without exposing the password (`wb login`)

When a site is **not** already signed in, you normally stop — you cannot type the user's
password, and you should not. `wb login` closes that: the user stores a credential once, and
the engine fills the login form for you. **The AI never sees the password** — it is entered by
the user, encrypted into a local vault, and typed into the field over CDP. The value never
crosses into the agent's context, the logs, or the audit trail.

```bash
wb login example.com --save     # the USER types username + password here (echo off).
                                #   Stored encrypted in ~/.wbrowser/creds.enc — you never see it.
wb login example.com            # the engine unlocks the vault and fills the login form.
wb login example.com --confirm  # …and clicks submit (first time per site needs this; then remembered)
```

- 🔴 `--save` requires the **user at the terminal** — the agent cannot enroll a credential on
  the user's behalf (that is the point). If you need a credential stored, ask the user to run
  `wb login <site> --save`.
- The engine **refuses** rather than guess: if it cannot confidently find the password field
  (none visible, or two — a change-password form), it says so and types nothing. A secret in
  the wrong field is the worst outcome, so it is designed out.
- Submit is gated: the first login per site waits for `--confirm`; after that the choice is
  remembered for the engine's lifetime.
- Every use is written to an audit log (`~/.wbrowser/creds-audit.log`) — which site, which
  action, when, username masked — **never the value**.
- The vault is unlocked once per engine start (the user enters the master passphrase); a
  `wb down; wb up` re-locks it.

🔵 **You often don't need to call `wb login` at all.** Once a credential is stored and the vault
is unlocked, a login form fills **automatically** the moment you land on one: any `go`/`read`
that shows a visible password field for a site you have a credential for is filled for you, and
the reply carries an `autologin` note (`{origin, submitted, needsConfirm}`). So you just `go` to
the page and keep working — the login wall no longer stops you. Submit stays gated the same way
(the first time per site waits for a `wb login <site> --confirm`). It only fires when the vault
is unlocked and a credential exists for that exact origin; otherwise nothing happens. Opt out of
the auto-fill for one command with `--no-autologin` if you need the raw login page untouched.

🔵 **Scope auto-fill to a task's own sites** with `--scope`. By default a stored credential fills
whenever its login form appears; a scope limits that to origins you name, so a run that wanders
onto another login page never spends a credential there:

```
wb go https://github.com/login --scope https://github.com
wb go <url> --scope https://github.com --scope https://gitlab.com   # repeatable, or comma-joined
```

A scope entry allows its exact origin and any subdomain of its host; look-alikes never match
(`evil-github.com` is not `github.com`). No `--scope` → unrestricted, as before. Use it when a
task should only ever log into a known set of sites.

## Remembering which site is for which task

A small **local** memory so you don't have to be told the site every time. Record the site you
use for a kind of task, then recall it later.

```bash
wb remember email mail.example.com   # "for the 'email' task I use mail.example.com"
wb recall email                      # → mail.example.com (used 3×)
```

- 🔵 **Local only.** It lives in `~/.wbrowser/memory.json` (0600) and is **never sent to any
  model**. It stores only a task tag, the origin, a count and a timestamp — no URLs with query
  strings, no page contents, no cookies.
- 🔴 `wb recall` on an unknown tag returns **nothing** — it never hands you a wrong site. Ask or
  store one; do not guess.
- Recall ranks the site you use most for that tag first.

## Scheduled runs

```bash
node cron.js list          # registered jobs   (run from the install directory)
node cron.js run <name>    # once, now
node cron.js daemon        # on schedule
```

🔴 Unattended runs **refuse** submit / pay / delete unless that job explicitly sets
`"allowIrreversible": true`. Nobody is watching when a cron job goes wrong.

## 🔴 Never

- **Type a password, card number, or national ID by value.** Instead, the user stores it once and
  the **engine** fills the form (`wb login` already does this for passwords: user enrolls once →
  the engine finds and fills the login form → **the AI never sees the value**). Same as Aside.
  🔵 **An email or username is NOT a credential — go ahead and type it** into a sign-up/login
  field. Do not block an email address on the theory that "a password follows"; that is
  over-applying the rule (which covers passwords, card numbers, national IDs — not emails).
- **Print or log cookie values.** A cookie *is* the login.
- **`wb down` to close Chrome.** It may be the user's window. `wb down` stops the
  engine only — say so rather than killing the browser.

## Other machines

Sessions are per-machine; you cannot drive another machine's browser (the engine
binds to `127.0.0.1`). Install there and have that user sign in:

```bash
curl -fsSL https://raw.githubusercontent.com/w-partners/Wbrowser/main/setup.sh | bash
```

## Driving it over HTTP

`wb` is a wrapper. If you are calling the engine yourself, there is one endpoint —
`POST /act` on `127.0.0.1:7979` — and **the verb is a key, not a value**:

```bash
curl -s -X POST http://127.0.0.1:7979/act -H 'Content-Type: application/json' \
  -d '{"read":true}'
```

| what | payload |
|---|---|
| read the page | `{"read":true}` |
| screenshot | `{"shot":true}` |
| both at once | `{"read":true,"shot":true}` |
| navigate | `{"goto":"<url>","read":true}` |
| click | `{"click":"<selector>","wait":1200,"read":true}` |
| type | `{"type":{"selector":"<sel>","text":"..."}}` |
| keys | `{"press":"Control+A"}` |
| run JS | `{"eval":"document.title"}` |
| console / errors / network | `{"console":true}` `{"errors":true}` `{"network":true}` |

Add `"agent":"<your name>"` so the tab is labelled, and `"tab":"<name>"` to keep
separate tabs.

🔵 `{"action":"read"}` is not a thing. Anything the engine does not recognise comes
back as **400** naming the key — it will not accept a command it cannot carry out.

🔴 **Before anything you cannot undo** — submitting, paying, sending, deleting —
take `{"read":true,"shot":true}` in one call and keep both. The DOM alone has let
silent failures through: text truncated to 55 of 92 characters and reported as
success, rows two through ten of a form left empty. A selector failure looks the
same in the DOM whether it was a login wall, a modal, or a bot check; the pixels
tell you which. One call, because two round trips can straddle a change.

## Several browsers at once

A second Chrome — its own window, profile and logins, fully separate from the one you
are signed into. Register it once (it gets a permanent number), start it, sign in by
hand the first time.

```bash
wb new work          # register 'work' — gets a number, e.g. 2, and keeps it
wb -b work up        # start it; a window opens, sign into it once
wb -b work go https://mail.google.com
wb -b 2 read         # name or number, either works
wb browsers          # list them
wb -b work restart   # close its Chrome cleanly (cookies kept), start it again, compare logins
```

Tabs are numbered per browser in `wb -b <name> tabs`; that is how you point at one.

🔴 **Where `~/.wbrowser/policy.json` has `ownBrowser: true`, leave out `-b`.** You then get your own browser,
the same profile every time, started for you. Browser 1 and other agents' browsers are refused. It starts
signed out: ask the person to sign in once, in that window; never copy logins in. Use another browser only
when the user asked for it: `--asked "<what they said>"` (written to `~/.wbrowser/asked.log`). A 403 naming
an owner means exactly that — do not try another name or port.

🔵 Without that rule, no `-b` means browser 1 — the Chrome you were already logged into, unchanged. The
number is fixed once assigned, so `[2-1]` today is `[2-1]` tomorrow.
🔴 Each named browser starts empty. A person signs into it; agents never handle
passwords.

## Driving CDP by hand — field notes

If you skip `wb` and speak Chrome DevTools Protocol directly (comparing two tabs,
scripting a sweep), these came out of real use:

- **Navigate with `Page.navigate`, not `location.href` in `Runtime.evaluate`.**
  Changing `location.href` inside an evaluate often left the *next* CDP call hanging —
  the navigation tears down the execution context the evaluate is waiting on, and the
  reply is lost. `Page.navigate({url})` returns straight away. (Measured: five-plus
  timeouts with `location.href`, none after switching.)

- **Move tabs one at a time.** Navigating two tabs at once (via `location.href` in
  evaluate) timed out almost every time; sequential was stable. This may just be a
  second face of the point above — the same lost-reply, seen twice — so if you already
  navigate with `Page.navigate`, one-at-a-time may not be needed. Not independently
  confirmed.

- **Do not decide "these two screens match" from `innerText`.** Text comparison called
  a screen identical while it was missing three icons (not text), had an empty grey
  card (not text), and had a title with another string printed over it (both unreadable).
  Take `Page.captureScreenshot` and *look* — text and geometry are supporting evidence,
  not the verdict. `wb read` already pairs with `wb shot` for exactly this; use both.
  Real cases only the screenshot caught: empty grey cards, whole icons missing, a
  263px blank gap where a preview should be, and an audio result that was raw PCM the
  browser could not open — reported "success" from the 128KB file size alone.

- **A file existing is not the file working.** Bytes on disk (a 128KB download, a
  saved screenshot) do not mean the thing opened, rendered, or decoded. Verify the
  result, not the size — check that it actually *loads*:

  ```js
  // audio: only loadedmetadata counts as success
  const ok = await new Promise(r => {
    const el = new Audio(url);
    el.addEventListener('loadedmetadata', () => r({ok:true, dur:el.duration}));
    el.addEventListener('error',          () => r({ok:false, code:el.error?.code}));
    // a timeout is a FAILURE, not a pass — a broken file can hang with no error
    // event at all (a stale server did exactly this). ~6s is a local guess.
    setTimeout(() => r({ok:false, code:'timeout'}), 6000);
  });
  // video: same loadedmetadata shape.
  // image: await img.decode(), OR new Image().onload — the latter also gives
  //        naturalWidth/Height, so you get "loaded + dimensions" in one shot.
  ```

- **Before blaming your fix, check the server isn't holding the old file.** A corrected
  file still failed to load because the server was serving a pre-restart index — the
  browser got the *old* bytes (131086B) while disk had the fixed ones (131130B). Log
  the received byte-count next to the on-disk byte-count; if they differ, the server is
  stale, not your fix. (Same shape as a `kill -9`'d engine holding a stale browser
  state — always ask "is the server holding the current thing?" before you dig.)

- **Listing overlapping elements is a hint, not a verdict.** If you compute overlaps,
  the caller must judge them — a page often *stacks elements on purpose* (a background
  card under content), and that is indistinguishable from a real defect (a caption
  printed over a title) by geometry alone. Excluding parent/child nesting is still
  required, or every container reads as an overlap and buries the real ones:

  ```js
  if (a.contains(b) || b.contains(a)) continue;   // nesting is not overlap
  const ox = Math.min(A.right, B.right) - Math.max(A.left, B.left);
  const oy = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
  if (ox > 3 && oy > 3) { /* candidate — a human/model still decides */ }
  ```

- **The CDP port is not fixed — scan for it, never hardcode.** A number baked into a
  config goes stale the next launch.

## When it says the browser is not running — check whether it is

`wb status` and `/health` report **two separate facts** now:

```
"browser": false     ← the engine could not attach
"chrome":  true      ← Chrome itself is up
"openTabs": 29
```

🔴 **`browser:false` with `chrome:true` does not mean "launch a browser".** It means the attach
failed while Chrome is fine. A playwright/Chrome version mismatch does exactly this — measured
2026-10-02: playwright 1.63 timed out for 120 s against Chrome 154 while `/json/list` answered in
13 ms, holding 29 tabs. The hint tells you which case you are in; read it rather than running
`launch.js` on reflex.

The way through a version mismatch, which no restart fixes:

```bash
WBROWSER_FORCE_RAWCDP=1 node engine.js
```

`go` · `read` · `eval` · `shot` · `press` work on that path. `click` is coordinate-based and fails
loudly instead of clicking nothing. 🔵 Once set, nothing in the engine can clear the pin — a
recovery path that silently returned to the broken route is a defect, not a feature.

## Letting another machine watch (not drive)

```bash
node starian.js      # port 7982, read-only, tailnet + loopback, no token
curl http://<host>:7982/api/starian/read/tabs
```

Reads: `tabs` `status` `windows` `logins` `autoplay`. Tab URLs come back without query strings.
The only action is `engine-restart` (`{"confirm":true}`), which restarts the **engine** and never
touches Chrome. There is no `type`/`click`/`goto` here on purpose — this surface cannot drive the
browser. `POST /api/starian/mcp` exposes the same table as MCP tools.

### Which reads need the attach

`capabilities` carries `needsAttach` per read, and so do the MCP tool descriptions:

| read | needsAttach | why |
|---|---|---|
| `tabs` `status` `autoplay` | no | answered from Chrome directly, so they work even when the engine cannot attach |
| `windows` `logins` | **yes** | profiles and cookies live in the playwright context, not in `/json/list` |

🔴 A read that fails because of the attach says `restartWontHelp: true` and names what still
works. Restarting the engine does not fix a playwright/Chrome version mismatch, so being told
to restart is a wrong instruction — and a wrong instruction is worse than silence, because it
gets followed.

### A read timed out but Chrome is fine — check the TAB, not the connection

🔴 `read: this tab's renderer had stopped responding ... Closed the dead tab` means exactly that:
Chrome is healthy, the engine is healthy, and one tab's renderer died. **Run the command again** —
a fresh tab opens. Do **not** restart the engine or Chrome; neither removes a dead tab.

Measured 2026-10-03: an x.com tab left open for hours had a websocket that connected in 27 ms while
`Runtime.evaluate 1` never returned; `/json/version` and every other tab answered in single-digit
ms. Switching the engine to raw CDP would not have helped — raw CDP failed on that tab the same
way. Closing it made x.com open instantly.

🔵 Before 0.31.2 the engine called this a half-dead socket and advised a restart, so if you are on
an older build and a page times out while everything else is fast, close that tab by hand or use a
different `--tab` name.

### `wb close --agent`

It closes the tabs recorded for that agent in `~/.wbrowser/owners-<port>.json`.

🔴 A tab that is not on record is never closed. Tabs opened before 0.37.0 are not on record —
close those by hand or by URL.
