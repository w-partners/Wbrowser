# Changelog

Notable changes per release. Dates are the release date; the repository history
has the detail.

---

## 0.43.1 — 2027-01-02

- The engine no longer leaves connections to Chrome open when attaching times out. On a very busy
  machine an attach that ran into its time limit right after the connection opened left that
  connection open for good — never used, never closed. One engine had gathered close to 6,000 of
  them, about five more a minute. The attach no longer has a step there that the time limit can
  land on.
- Tabs an agent opens are no longer left open for good on a very busy machine. To close an agent's
  tabs later, the engine records whose tab each one is, and it needs Chrome's id for the tab to do
  that. It waited 800ms for that id; on a machine under heavy load Chrome answered later, the record
  was dropped; the idle sweep skips a tab on no record, and after the engine restarts nothing
  closes it — hundreds piled up over two days.
  The record now waits up to 15 seconds (a command on a choking machine is slower, instead of
  leaving a tab behind), and a tab that still gets no id is said in the engine log instead of being
  dropped silently.

## 0.43.0 — 2026-12-31

- A page with a video or a recording on it is now watched and listened to by default. `go` (and any
  read) answers at once and says the analysis has started; it runs behind the reply. The first read
  after it is ready carries the result, and `wb video '<url>'` — the reply prints the exact line —
  waits for it. Three parts, all local: frames to look at, what is said, and what is heard.
- New: sounds other than speech are named (music, applause, an engine …) with loudness, through
  `earshot` when it is installed. A clip over 21 seconds is heard in three
  places (start, middle, end; 7 seconds each). Without it the reply says so.
- New: audio pages and audio files work (`wb video` used to need a picture). A clip with no sound
  track says so instead of failing.
- New MCP tool `browser_video`; MCP clients could not reach this at all before.
- The site's own captions in the spoken language are used first (YouTube); else speech is transcribed
  locally. `--whisper <model>` always transcribes.
- A long transcript is written whole to `transcript.txt` beside the frames, and the path is printed;
  before, everything after line 40 was out of reach from `wb`.
- Frames of a long clip are listed in the order they appear (`kf_10370` used to come before `kf_1794`).
- `wb down` also stops a running transcription.
- Speech uses the Whisper `small` model when it is already on the machine (better Korean and accents),
  else `base` as before. Nothing is downloaded for it.
- Not started on its own: clips over 10 minutes or of unknown length, live streams, feeds and search
  lists, profiles, silent background loops, notification sounds, and a fourth clip while three are
  in line. `wb video` still does all of these. A failed clip is tried again on a read ten minutes later.
- Without `yt-dlp` the first page with media says so once, then reads stay quiet about it.
- One speech or sound job at a time on the whole machine, at low priority. The downloaded clip is
  deleted after an automatic run; frames are kept a day. `WBROWSER_AUTOMEDIA=0` turns the automatic
  part off.
- Limits: a video behind a login fails with the reason (your cookies are not handed to the
  downloader). The page address is requested a second time, from outside the browser, and `yt-dlp`
  follows what that page points to. The player's own address is refused when it names this machine
  or the local network, but only by name: a public name that resolves to a private address is not caught.

## 0.42.1 — 2026-12-30

- The engine no longer piles up connections to Chrome. When the browser link dropped and several
  commands arrived at once, each one attached on its own and only the last connection was kept; the
  others stayed open, each attached to every tab, for the life of the engine. On a busy machine one
  engine was found holding 27 connections where a quiet one holds 2-3. Commands that arrive while an
  attach is running now share it, and a connection that is replaced, unusable (no context) or lands
  after its attempt was given up is closed. Closing only disconnects: no tab is closed and Chrome keeps
  running.
- Restart the engine (`wb down && wb up`) to let go of connections an older engine is holding.

## 0.42.0 — 2026-12-29

- Every look at a page now says how long ago the last input on it was: `sinceInputMs` in the reply,
  `since last input: 1.4s` in `wb`, on both lanes. The MCP server and the skill tell the model to look
  again for at least 1 second before repeating a click whose effect is not visible yet. The idea is
  FlashCUA's (CMU, 2026-12-22): without the elapsed time, models retry when nothing seems to change.
  Input spacing (0.8–2.5s) is unchanged. A page just opened, with no input yet, carries no such line.

## 0.41.1 — 2026-12-26

- 🔴 On a headless Linux browser, service workers and shared workers no longer say `HeadlessChrome`.
  The page was given plain Chrome, but its workers are separate targets the page's override never
  reached: they sent `HeadlessChrome` in the `User-Agent` header and read it from
  `navigator.userAgent`. A site seeing its page and its workers disagree about the browser has a
  ready-made bot signal, and sites such as x.com run both kinds of worker. The engine now catches
  each new worker as it starts and gives it the page's user agent and client hints (header,
  `navigator.userAgent`, `navigator.appVersion`); a worker that refused is named in the next `go`
  reply. Needs Node 22+.
  Known limits: the browser's own download of the worker script still says `HeadlessChrome` (nothing
  reachable over DevTools changes it; launching with `--user-agent` would, but empties the detailed
  client hints — a worse tell). It races the automation library's own release of the worker
  (measured 15 of 15 covered, not guaranteed). On a phone-mode (`m.` host) tab the workers present
  desktop Chrome. Where the page itself cannot be disguised (headless Windows/macOS) neither are
  the workers. A headed browser has none of this.

## 0.41.0 — 2026-12-06

- 🔴 Typing follows the measured shape of a hand. Each key is now **held** 45–110ms and the gap to
  the next key is 35–145ms, drawn separately from a log-normal (most keys near the middle, a thin tail
  of slow ones). Before, the gap was a flat uniform 35–140ms and a typed character was pressed and
  released in the same instant — no hold at all on either lane.
- 🔴 Long text is no longer sped up. Past ~340 characters the old spacing tightened to fit 30 seconds,
  with pauses and slips switched off — 5,000 characters went in at ~6ms a key. Now long text takes as
  long as a person takes, and `wb`, the MCP server and cron jobs wait accordingly (their limit grows by 1s a
  character). Expect ~15–20s per 100 latin characters and 45s+ per 100 Hangul characters.
- 🔴 Hangul goes through the IME the way a Korean keyboard does: composition start → update
  (ㅎ → 하 → 한) → commit, with a key-229 press per step, instead of a pasted character. A slip is now
  possible in Hangul too (a wrong final, backspaced inside the composition). Not in password fields.
  Known: Chrome reports the closing `compositionend` with `isTrusted: false` on every DevTools commit
  path tried; start and updates are trusted.
- Pauses: 250–750ms after punctuation or a line break, 1.5–4s between paragraphs (a blank line).
- The raw-CDP lane now presses punctuation as real held keys (US-layout `code`/`keyCode`, Shift where
  needed) instead of inserting text, gives letters, digits and Backspace their `code`, and never slips
  in a password field. CRLF line endings are one Enter.

## 0.40.0 — 2026-12-04

- 🔴 Posts on one site are spaced 10–15 minutes apart, on every command. Before, only cron jobs were
  spaced; a command could post every 30 seconds as long as the text changed. A send carrying 300 or more
  characters now waits for the last post on that site plus a random 10–15 minutes, and the 429 says when it
  may go. Short replies and chat lines are not affected.
- 🔴 `go` straight to a write page is refused — Naver blog (`PostWriteForm`, `postwrite`), Naver cafe write,
  Tistory `/manage/newpost`, Brunch `/write`. A person opens the site and clicks Write; do the same.
- 🔴 A browser that draws in software (headless, SwiftShader) cannot post: sites read that as a bot.
- 🔵 `--keep` no longer keeps a tab for ever. It lasts 60 minutes (`WBROWSER_TAB_KEEP_MIN`, up to 120),
  then the tab closes once it is unused. Kept tabs that never closed were one way tabs piled up.

## 0.39.3 — 2026-12-03

- 🔴 `wb go` that did not navigate now fails instead of passing. On a first launch a `go` could print only the
  startup lines and exit 0 without opening the page, so the next command found no page. A `go` reply with no
  `goto` and no error now prints `❌ go did not navigate`, shows what the engine answered, and exits 1 —
  a script checking the exit code sees it, and the reply says where it went wrong.

## 0.39.2 — 2026-12-02

- 🔒 What a password field holds no longer leaves the page. Chrome fills saved logins in by itself, and
  `go` and `read` printed the value of the password field in plain text; clicking the field and `eval`
  did too. Password, one-time-code and card fields now say `(filled)` or `(empty)`, without a length —
  also when "show password" has turned the field into plain text. `eval` results, its errors and
  `console` have those values replaced with `(hidden)`, frames and open shadow roots included.
  Not caught: an eval that encodes the value first, and a screenshot of a password the page is showing.
  If a saved password appeared in an earlier run's output, change it.

## 0.39.1 — 2026-12-01

- `goto` no longer reports a failure when the site redirects to another address — `http://naver.com`
  to `https://www.naver.com`, or a page that sends you to a login on another host. The page had
  loaded; the command stopped there anyway. A tab that never left the page still fails.

## 0.39.0 — 2026-12-01

- ⚠️ One tab per agent. Opening another closes the one before; a command in a second tab waits for the
  first to finish. `--window` opens a window, it no longer keeps two.
- ⚠️ Tabs do not outlive the work. `--close` on the last command (or `wb close`, `browser_close`) closes
  the agent's tab; a cron job's tab goes when the job ends; a tab unused for 5 minutes is closed
  (60 when text is typed and not sent, or a person is needed). Never mid-command, never a tab a person
  opened or handed over, never another agent's. There is no switch to turn it off.
- `--keep "<what the user said>"` leaves a tab open because the user asked. `wb close --kept` closes it.
- New, off by default: the own-browser rule. With `{"ownBrowser": true}` in `~/.wbrowser/policy.json`
  every agent drives its own browser — made and started the first time, the same profile ever after —
  and is refused the shared one and everyone else's, by the engine, whether it comes through `wb`, MCP,
  cron or HTTP. `--asked "<what the user said>"` lets one command through and writes it to
  `~/.wbrowser/asked.log`. A browser nobody used for 30 minutes is closed and comes back when needed.
- Nothing is copied from your own Chrome into a named browser any more (saved passwords were, on
  native installs). On WSL its profile always lands on the same drive.
- A page an agent's tab opens (popup, new tab) is the agent's, reachable as `--tab popup`.
- Chrome's HTTP endpoints are asked with a time limit; a close Chrome refuses is no longer counted as done.
- `/tabs`, `/windows` and the rest ask who you are too (headers `X-Wb-Agent`, `X-Wb-Asked`) where the rule is on.
- The tab cap no longer closes another agent's tab.

## 0.38.1 — 2026-12-01

- `setup.sh` prints only ASCII again (an arrow and a dash came out as `?` on a Korean Windows console).
- The repository's check stopped at that line on every push since early November, so the unit tests behind
  it did not run there. It installs the dependencies first now and runs them.

## 0.38.0 — 2026-12-01

- ⚠️ `eval` only reads: code that clicks, sets a field or submits is refused (400) before anything
  in the command runs. Use `click`, `type`, `press`, `upload`. The check reads the code's text.
- ⚠️ Pacing that only cron jobs had now holds for every command, on both lanes, with no off switch:
  0.8–2.5s between input steps on a page; a post, message or payment goes out no sooner than 30–45s
  after the page loaded; the same content is refused for 10 minutes unless a new `--idem` key is
  given; at most `WBROWSER_DAILY_SUBMITS` (100) submissions per site per day. Only a hash of the
  content is kept. Cron jobs that click, type or upload can no longer turn dwell and jitter off.
- New `wb upload <selector> <file…>` (and `browser_upload`): one file at a time, as a trusted file
  choice. A copy is uploaded with EXIF/XMP/GPS/comments removed and the picture itself untouched
  (JPEG, PNG, WebP); HEIC/AVIF/TIFF are refused; other files go in as they are.
- The raw-CDP lane's `type` now uses the selector, clears the field, sends real keys, and reads the
  field back (422 when it does not match). It used to type into whatever had focus.
- `press` on the raw-CDP lane sends real keys (Enter, Tab, arrows, modifiers); before, Enter reached the
  page without submitting or typing anything. `idem` works on MCP `click` and `press`.
- `wb status` says when timezone, language, platform or graphics differ from this browser's earlier
  runs, or WebGL is drawn in software; `WBROWSER_STRICT_FINGERPRINT=1` stops input then.
  `WBROWSER_TZ` pins the timezone (Linux/macOS Chrome). Nothing is spoofed.
- The client waits up to 120s for a command (was 90; MCP 60).

## 0.37.0 — 2026-12-01

- The engine no longer leaves marks a site can read: no title prefix, no window globals, no
  border drawn into the page. Who drives a tab is in `wb tabs` (`~/.wbrowser/owners-<port>.json`).
- Uses patchright-core instead of playwright, so the CDP Runtime domain is not held open on
  every page. Run `npm install` after updating.
- ⚠️ `console` / `errors` now read the current document's log when asked; lines from before a
  navigation are gone. The Runtime domain is on only for that moment.
- ⚠️ Tabs that agents had open before the update are listed as yours afterwards (their owner was
  recorded in the page, which the engine no longer looks at). Close them, or `wb take <#>`.
- `read` reads again, once, when the page is replaced while it is being read.

## 0.36.1 — 2026-11-16

- Docs: the `restart` note no longer says a long-running Chrome holds "gigabytes" of deleted
  cache files. That size was not measured; the note now says only that the files stay open
  until Chrome closes.

## 0.36.0 — 2026-11-16

- `wb -b <name> restart` closes a named browser's Chrome the way a person would
  (`Browser.close`, so cookies are written out), starts it again on the same profile and
  prints the logins before and after (when its engine was answering). The engine is stopped only
  after Chrome has closed, so a close that fails changes nothing; Node 22+ (built-in WebSocket). A Chrome left up for weeks keeps
  deleted cache files open; the disk gets that space back only once it closes.
  It refuses browser 1 (your own Chrome), and refuses a port whose process cannot be shown
  to run that profile (on WSL with Windows Chrome it cannot, so close the window and `up`).
  A Chrome that is still running 15s after `Browser.close` is left alone, not killed.
  It starts Chrome with the current shell's settings, so it refuses when the running Chrome
  has a different proxy or language (`WBROWSER_PROXY`, `WBROWSER_LANG`) — a proxy is never
  dropped by a restart.

## 0.35.0 — 2026-11-16

### Stops for a person
- A captcha, a second-factor prompt or a block notice ("unusual activity", "보호조치") is
  checked for before a command's clicks, typing and `eval`, and again after them (waiting for
  a page the submit starts loading within about half a second; one that comes up later is
  caught by the next command's check). When one is up, nothing more is clicked, typed or
  evaluated, and the reply says `reconnect: true` with `challenge: {kind, reason, url}`.
  Finish it by hand in that tab and run again; nothing solves it. A captcha already solved
  (its response filled in) and the invisible reCAPTCHA badge do not stop work. A page that
  cannot be checked says so in `done` instead of passing as clear. A `go` that only reads
  does not stop: it reports the page in `challenge` (`stopped: false`) and a note.
- Automatic login fills a site at most once per 30 minutes after a real submit. The same login
  page coming back after that is handed over (`challenge.kind: "login-expired"`) instead of
  being filled again. A fill that fails now says `autologin.error` instead of nothing.
  `POST /cred/login` stops the same way: on a challenge page, or on the same login page
  within 30 minutes of a submit, it answers 409 with `reconnect: true`.
- `cron` jobs stop at a step that needs a person.

### Typing and clicking
- Keys are 35–140ms apart (was 50–150), with a pause after a sentence or a comma, and now and
  then a neighbouring key that is backspaced (never in password, number, email, phone or URL
  fields). Clicks are held 50–130ms.
- ⚠️ `type` now checks that the field holds what was typed (Hangul compared after NFC). If
  not, it retypes once without key events; still wrong → 422, and nothing after it in the
  command runs. A `maxlength` cut, or a page that reformats the text the same way both
  times, is reported in `done` rather than failed. The comparison is exact (a dropped space
  counts); rich editors only need to contain the text, with spacing collapsed.
  A field that cannot be read back after typing (it vanished, the page moved on) is a 422
  too, and nothing is retyped.
- Off-screen elements are reached with the mouse wheel before clicking or typing.
- Input only goes to a visible tab: a background tab is brought to the front, and a
  minimized window is refused with 409.
- The fallback lane (raw CDP, when playwright cannot attach) has the same key spacing, wheel
  scroll before clicks and challenge stops, but no typos, no wheel before typing, and no
  check of the typed text.

### Run once: `--idem`
- `wb --idem <key> …` (or `"idem"` in `/act`) runs a command at most once per key, for 7
  days. Asked again, it returns the first run's reply (`idem.replayed: true`). While the
  first run is going, or if it stopped after clicking or typing without finishing, the key
  answers 409 until a person checks and clears it with `POST /idem/forget {"key": …}`.
  A run that failed before its first click or key frees the key; one whose reply carries an
  error (a failed `eval`, read, screenshot, `collect`, `video`, or an automatic login that
  failed to fill or to submit) is never stored as done. A key older than 7 days is forgotten.
  The CLI refuses `--idem` on commands that do not go through the engine's reply (for
  example `login`, `take`, `shot`) rather than ignore it.
  Records are in `~/.wbrowser/idem.json` (owner-only; `WBROWSER_IDEM_FILE` to move it).

### Scheduled jobs are paced
- Jobs start 0–10 minutes after their minute (`jitterMinutes`), run one at a time, and stay
  30–60s on a page after each `goto` (`dwellSeconds`). `dailyMax` caps runs a day (a run
  counts once it succeeded or clicked or typed anything; one that failed before any input does
  not). `verifyUrl` / `verifyText` check the result from outside, without a login.

### Also
- `WBROWSER_LANG` (e.g. `ko-KR`) sets the browser language for launched Chrome; an invalid
  value stops a new launch, and a Chrome already running with another language is reported.
- A headless launch warns that its WebGL renders in software (SwiftShader).
- `browsers add` refuses a name with characters outside `A-Z a-z 0-9 _ -` or one that differs
  from an existing name only in case, so two browsers can never share a profile folder.

---

## 0.34.0 — 2026-11-13

### Human-shaped input is no longer optional
⚠️ Breaking: options that bypassed it are gone.
- `WBROWSER_HUMAN` and `WBROWSER_MOBILE` no longer exist. Curved clicks, uneven typing,
  the after-`go` warm-up and the phone on `m.` sites are always on.
- `type --fast` and a fixed `delay` are refused with 400 and a reason, before anything in
  the command runs, instead of being quietly accepted. Send the command without them.
- Login autofill and the "Sign in with Google" button now click and type through the same
  human paths; they used to set values in one shot and click instantly.
- `press` waits a human beat and holds the key 40–120ms, on both lanes.
- A login autofill whose submit button cannot be clicked now says `submit not clicked: …`
  (and audits `submit-failed`) instead of reporting a submit that never happened.
- Clearing a field before typing is done with keys (select-all, Backspace), not by setting
  its value.
- An element with no box to aim at (zero-size) is reported as not clickable instead of
  being clicked the direct way.

### Fixed
- `wb status` no longer leaves a `chrome://version` tab behind each time it runs. When the
  launch record did not describe the attached Chrome, the profile lookup opened that page in
  a new tab and never closed it — one machine had 73 of them. The engine's own profile probe
  now also closes its tab when loading it times out.
- `wb login` exits with an error when the fields were filled but the sign-in click failed,
  instead of printing ✅. A `go` that triggers autofill prints the same failure.

---

## 0.33.0 — 2026-11-10

### Input that moves like a person, by default
- **Clicks** travel a curved, eased path to a point inside the element (not its exact
  centre) and are held briefly before release. Playwright's own actionability checks still
  run first, so a covered or moving element is refused just as before.
- **Typing** spaces keys 50–150ms apart at random instead of an even 25ms beat. Past 300
  characters the spacing tightens (still uneven) so the whole text lands in about 30 seconds,
  inside the client's request limit, and the reply says so.
  An explicit `delay` still gives a fixed beat; `--fast` still sets the value in one go.
- **After `go`** the pointer drifts and the page scrolls a little and back to the top, so a
  `read` or `shot` that follows sees the same thing as before.
- A click aims at a random point the element itself would receive; if none qualifies (a
  wrapped link's gap, a badge over part of it) it uses the centre playwright already checked.
- The raw-CDP fallback uses the same paths and timings.
- `WBROWSER_HUMAN=0` turns all of this off.

### Mobile sites get a phone
A `go` to an `m.` host (e.g. `m.example.com`) presents the tab as a phone — user agent,
client hints, a 390×844 touch viewport — before the request leaves, so the site serves its
mobile build. Any other host turns the tab back into the desktop it is.
`WBROWSER_MOBILE=0` turns it off. On the raw-CDP fallback the switch covers only that
navigation's own request (the lane's CDP session closes after each command), and the
reply says so.

### Headless no longer says so
On a headless browser, pages and servers used to see `HeadlessChrome` in the user agent.
Every `go` now presents it as the plain Chrome it is, with exactly the client hints Chrome
itself sends (measured identical on Linux). On other systems running headless, where those
hints cannot be reproduced, the UA is left alone and the reply says so — no invented values.
If the override cannot be set, the `go` still runs and the reply says `identity not set: …`.

### `WBROWSER_PROXY`
Set it when Chrome starts (`http://host:port` or `socks5://host:port`) and all traffic,
including WebRTC, goes through that proxy. A proxy URL with a username/password is refused
with an explanation — Chrome cannot use credentials there. If Chrome is already running with
a different proxy, `wb up` says so instead of implying the new one applies. `wb status`
shows the proxy Chrome was started with.

---

## 0.32.3 — 2026-11-07

### Named browsers start on their own port again
Since 0.32.2, `wb -b <name> up` started that browser's engine on the default port 7981
instead of its own, where it failed because browser 1's engine already held 7981. The
log-keeping lines added in 0.32.2 were placed between the port settings and the command
that starts the engine, so the engine never received them. Browser 1 was unaffected —
its ports are the defaults — which is why it went unnoticed. A test now checks that the
engine is launched with the browser's ports.

---

## 0.32.2 — 2026-10-12

### The tab cap holds on a busy machine
Agents are held to 8 tabs; older ones are closed as new ones open. Reported: 107 agent tabs
open at once, until the browser connection and then the raw-CDP fallback stopped answering.
Two holes:
- The cap only counted tabs that answered "are you one of ours?" within 600 ms. On a heavily
  loaded machine none answered, so it counted none and closed none. Tabs the engine opened
  itself are now counted from its own record, whether or not they answer.
- The raw-CDP fallback opens tabs too, and had no cap at all. It now keeps the same record
  and the same limit. Tabs you opened yourself are never counted or closed, on either path.

### `wb shot` says why there is no screenshot
When a capture failed, the engine reported the reason, and `wb shot` threw it away and
printed only "Screenshot is empty". It now prints the reason (for example a timeout). The
MCP `browser_screenshot` tool passes it on too.

### Restarting the engine no longer erases its log
`wb up` truncated the engine log at every start, so the restart that follows a failure
destroyed the record of that failure. The log is now appended to, with a line marking each
start, and rotated once at 5 MB.

---

## 0.32.1 — 2026-10-12

### Profile names on Linux and macOS
The profile folder name was cut from the `chrome://version` path on `\` only. On Linux
and macOS that path uses `/`, so `wb windows`, `/session` and `/logins` showed the whole
path where a name belonged, and an account hint naming the folder (`Default`,
`Profile 3`) could never match. Both separators are handled now, in one place.

### A pointer to a file that does not exist
The note beside the engine's 127.0.0.1 bind told readers to put `gate.js` in front of
it for outside access. No such file has ever shipped. The note now says what is
actually needed: your own authenticating proxy in front, with the bind left as it is.

---

## 0.32.0 — 2026-10-03

### A tab's owner is no longer recorded only in a place the page can erase

The title tag (`[1-2] my-agent …`) is how `wb close --agent` and the raw-CDP lane find an agent's
own tabs. But **the title belongs to the page.** An SPA rewrites it whenever it likes — X does, for
the unread count — and a MutationObserver puts the tag back. Anything that replaces the document
takes that observer with it, and from then on the tab cannot be identified at all.

Reported 2026-10-03: a tab read `[1-?] influencer-whitegun (1) WhiteGun on X…` right after opening
and plain `(1) WhiteGun on X…` minutes later. `wb close --agent influencer-whitegun` then answered
*"no open tabs"*, and five tabs were left open because none could be told apart from a person's.
The raw-CDP lane refused to attach for the same reason, advising restarts that could not help.

The stamp has always also set `window.__wbrowserAgent`, which survives title rewrites. That is now
used as a second route:

- **`wb close --agent <name>`** scans titles first (one HTTP call for every tab at once); if that
  finds nothing it asks each page directly, and says so — *"title tags were gone (the page rewrote
  them); identified 1 tab(s) by asking the page instead"*.
- **The raw-CDP lane** does the same before refusing to attach.
- **Only exact answers are claimed.** A page that does not answer is left alone — closing a tab we
  could not identify is the accident this exists to prevent, so silence is never consent.

Measured end to end: with the title tag stripped and the observer disconnected (the reported state),
`wb read` reached the tab and `wb close --agent` closed exactly it, leaving an untagged tab on the
same URL untouched.

🔵 A 3-minute watch found no natural decay — tag and observer were alive at every 20s sample. The
loss is event-driven, not time-driven, so this fix deliberately does not depend on identifying the
event: whenever the title tag is missing, ask the page.

---

## 0.31.3 — 2026-10-03

### On the raw-CDP fallback, an agent can find its own tabs again

`wb close --agent <name>` matches on the `[1-2] <agent>` title tag. The fallback's `createTab`
never applied one, so tabs an agent opened on that path were invisible to it: `wb close` answered
*"no open tabs"* and closed 0 while the tabs sat open on screen. Reported 2026-10-03 — an agent
left five tabs behind rather than risk closing a person's.

The tag script now lives at module level and **both lanes use that one source**, so they cannot
drift into tagging different things. Same failure shape as 0.31.2's dead-tab cleanup, which lived
only in `rawcdp.js` and therefore ran only when the engine was *already* degraded: behaviour that
differs by code path, where the untested path is the broken one.

Two details that were wrong on the first attempt and are now pinned by tests:

- **It stamps after the page settles.** Stamping right after `createTab` reported `stamped` while
  the title stayed bare — the tab is `about:blank` or mid-navigation then, and the navigation
  replaces the document, taking the title with it.
- **It reads the title back before claiming success.** The first version pushed `stamped`
  unconditionally and was wrong on the very first run. When the tag does not take you now get
  `stampWarning` saying so, and what it costs: `wb close --agent <name>` will not find that tab.

Verified end to end on the fallback: `done:["newtab","stamped"]`, title
`[1-?] stamp-probe2 Example Domain`, then `wb close --agent stamp-probe2` → **Closed 1 tabs**,
leaving an untagged tab on the same URL untouched.

---

## 0.31.2 — 2026-10-03

### A dead tab is not a dead socket, and restarting cannot fix one

`wb go https://x.com/home` timed out at 90s. The engine said the browser socket was half-dead,
reconnected (no effect), then advised restarting the engine, then restarting Chrome. **None of
those remove a dead tab**, which is what this actually was.

Measured: that x.com tab had been open for hours. Its websocket connected in **27 ms** and
`Runtime.evaluate 1` never returned — while `/json/version` and every other tab answered in
single-digit milliseconds. Chrome was healthy. The browser socket was healthy. One renderer was
gone. Closing that tab made x.com open instantly.

So on a read timeout the engine now asks **this tab** before blaming the connection:

```
"readError": "read: this tab's renderer had stopped responding — Chrome and the engine are
 both fine (Chrome answered raw CDP instantly; so did the other tabs). Closed the dead tab.
 Run the command again and it will open a fresh one.
 🔴 Do NOT restart the engine or Chrome for this — neither one would have removed the dead tab."
```

The probe is a fresh websocket to that one target plus a trivial `evaluate`, bounded at 2.5s, and
it only runs on a path that has already spent 30s. Unmeasurable returns `null`, not `false` — a tab
we could not measure is never closed.

Three agents spent hours on this, and one filed a request to switch the engine to raw CDP, which
would not have helped either: raw CDP failed on that tab exactly the same way. The automatic
dead-tab cleanup shipped in 0.13.9 lived only in `rawcdp.js`, so it ran **only when the engine was
already on the raw-CDP fallback** — never on the healthy playwright path where this happened.

---

## 0.31.1 — 2026-10-02

### The tab list no longer needs the attach that may be broken

`GET /tabs` started with `await connect()`, so when playwright could not attach it returned
502 — telling a remote caller to restart the engine, which cannot fix a version mismatch. The
tab list is what someone reads to find out *what happened*, including when the attach is the
thing that broke, so it now falls back to Chrome's own `/json/list`.

The fallback is degraded on purpose and says so: `via: "rawcdp"`, and `drivenBy` comes back
`null` rather than claiming nobody is driving a tab — that mapping lives in the engine, not in
Chrome.

### An error that cannot be acted on no longer pretends it can

The engine's generic advice is "restart the engine". When playwright simply cannot attach to
this Chrome version, no restart helps. Reads that fail that way now carry:

```
"restartWontHelp": true,
"cause": "the engine could not attach to Chrome (playwright ↔ Chrome version mismatch …)",
"whatWorks": "reads that go through Chrome directly (status, autoplay, tabs) still work …"
```

A wrong instruction is worse than silence, because it gets followed.

### Which reads need the attach is now stated up front

`capabilities` and the MCP tool descriptions both carry `needsAttach`, from the same table. A
caller learns that `windows` and `logins` depend on playwright **before** one of them fails,
instead of inferring "the browser is broken" from a 502 on two reads out of five.

### Fixed: a local file tab was listed as `null/C:/Users/...`

`URL.origin` is the literal string `"null"` for `file:`, `data:` and `blob:`, so stripping the
query string left a path with `null` glued to the front. A reader cannot tell that from a broken
list. `safeUrl` now builds from the protocol when there is no real origin, and `test/safeurl.test.js`
pins both halves — the query string must still never survive, because this string is logged.

### `scripts/test.sh` says whether Chrome is running

Two tests need a live browser. Reporting their `ECONNREFUSED` the same way it reports a bug trains
people to ignore red, so the runner states Chrome's status before running, and on failure with
Chrome down it says to check whether every failure is just that.

---

## 0.31.0 — 2026-10-02

### `wb status` and `/health` no longer tell you to start a browser that is already running

If the engine could not attach to Chrome, `/health` said *"The browser is not running — start it
with node launch.js"* — **while Chrome was up and holding 29 tabs.** Measured today: playwright
1.63 bundles Chrome 153 and times out attaching to Chrome 154, and `/json/list` answered in 13 ms
the whole time. So the one sentence on screen sent people to launch a second browser, and the real
cause was never named.

`/health` now **asks Chrome directly** before concluding anything, and reports two separate facts:

```
"browser": false,    ← we could not attach
"chrome":  true,     ← but Chrome itself is there
"openTabs": 29,
"hint": "Chrome IS running (29 tabs) — do not start another one. The engine cannot attach
         to it. Try \"wb down && wb up\" first; if that does not help, set
         WBROWSER_FORCE_RAWCDP=1 to drive Chrome over raw CDP, which does not depend on
         playwright matching Chrome's version."
```

Collapsing those two facts into one field was what made the engine unable to say *"it is there but
I cannot reach it"* — the state it was actually in.

### A control surface for a browser you cannot drive from it

New `starian.js` (port 7982): read-only HTTP + MCP over the tailnet, so another machine can see
what this browser is doing. **It cannot drive it.** `type`, `click`, `goto` and anything touching
credentials are deliberately absent — the one action is `engine-restart`, which requires
`confirm:true`, restarts only the engine, and never touches Chrome (it may be your window).

- `GET /api/starian/read/{tabs,status,windows,logins,autoplay}` — tab URLs have their query
  strings stripped, because tokens travel in query strings.
- `POST /api/starian/mcp` — JSON-RPC 2.0. `tools/list` is derived from the same capability table
  the REST routes use, so the two cannot drift apart.
- Every call, **including every refusal**, is appended to
  `~/.local/state/wbrowser/starian-audit.log` with who made it.
- tailnet (100.64.0.0/10) and loopback only. The engine itself stays on 127.0.0.1.

### `health` answers in 0.03 s instead of 8.9 s

It was waiting on the engine, which waits on Chrome: 38.5 s under load here. A liveness probe that
outlasts its caller's patience gets reported to the user as *"site is down"*. Now a TCP connect
decides alive-or-dead, the engine's own answer is refreshed in the background, and an aged answer
**is labelled with its age** rather than served as current. What was never measured says so instead
of guessing.

### Fixed: three tests failed for a day while the suite reported OK

`test/fallback_recovery.test.js` uses `node:test`, which on node 22 prints `# fail 3` and **exits
0**. A loop that judged by exit code called it OK. The failures were real: the raw-CDP pin added in
0.27.1 reads `process.env` on its first line, and the test's vm sandbox had no `process`.

- `scripts/test.sh` is now the way to run the suite. It reads each file's summary, not just its
  status, so a runner that exits 0 with failures cannot hide them.
- The pin's contract is now tested: when pinned, recovery must decline **without probing** —
  each attach attempt leaves another utility world inside Chrome, so probing makes the original
  problem worse.

---

## 0.30.0 — 2026-10-02

### Starian control surface — read your browser from the tailnet, without opening it

A new `starian.js` serves the Starian spec (`health` · `capabilities` · `read/<name>` ·
`action/<name>` · MCP at `/api/starian/mcp`) on port **7982**, so a voice assistant or another
agent can ask what this browser is doing.

🔴 **It is a separate process on purpose.** The engine binds to `127.0.0.1` because reaching
that port means driving every session the user is signed into — `docs/DESIGN-remote-handoff.md`
calls this "the hard constraint that shapes every option", and the README says never expose it.
Moving the engine to `0.0.0.0` to satisfy a spec would hand a logged-in Chrome to anything on
the tailnet. This is the shim that design doc already recommended (Option A): it listens on the
tailnet and talks to the engine over loopback.

**What that means for the table:** everything exposed is read-only or narrowly scoped.
`type`, `click`, `goto` and the credential endpoints are deliberately **not** reachable. Someone
on the tailnet can see what the browser is doing; they cannot drive it.

| reads | |
|---|---|
| `tabs` | open tabs and who is driving each — **query strings stripped**, since a tab URL can carry a session token |
| `status` | engine build, whether Chrome is attached |
| `windows` | windows and profiles |
| `logins` | signed-in domains only (cookie values never leave the engine) |
| `autoplay` | whether Chrome can make sound (reuses `scripts/check-autoplay.js`) |

| actions | |
|---|---|
| `engine-restart` | `danger:true` — restarts the **engine**, never Chrome (it may be the user's window) |

One table feeds both REST and MCP, so they cannot drift. `tools/list` is 1:1 with
`capabilities`, verified. Danger actions are refused without `confirm:true` at **both** doors —
a gate on one would be no gate. Access is tailnet (100.64.0.0/10) and loopback only; every call
is written to `starian-audit.log` with `by`, including refusals.

🔵 Fixed during the build, twice over, in the same two ways this project keeps failing:
a 30s engine timeout called a healthy engine dead (it answered in 35.9s — *slow is not dead*),
and the first version replaced the engine's full diagnosis with `engine returned 500`
(*the value existed and the screen dropped it*).

---

## 0.29.1 — 2026-10-02

Same reporter, same day, measured on their own machine: 0.29.0's tab recovery **did not work where
the accident had happened**.

### The snapshot is now written by `launch.js`, not only the engine

0.29.0 wrote the open-tab list from the engine's `/health`. The machine that lost its tabs
runs Chrome **without** the engine — so `tabs-*.json` never existed there, and the next
restart would have lost tabs just as silently. A recovery aid that only exists where the
accident does not happen is no aid at all.

`launch.js` now takes its own snapshot on every run, so an engine-less host accumulates a
record too.

### "No record yet" is no longer the same silence as "nothing missing"

With no snapshot file, 0.29.0 printed nothing — identical to a clean restart where every tab
came back. On the machine that had just lost tabs. It now says so, and says a record is being
started.

🔴 **Order matters and was wrong first:** taking the snapshot before reporting made the warning
impossible to observe — the fresh write satisfied the very check meant to flag its absence.
Measured by deleting the file: with the old order the warning never printed. `reportMissingTabs()`
now runs before `snapshotTabs()` on both paths, and a structural test fails if that is ever
reversed.

### The healthy autoplay case prints one line

With only the failure path printing, *"checked and fine"* and *"never checked"* looked the same
from outside — both a bare `ALREADY_UP`. One line buys the distinction:

```
autoplay    ✅ allowed (pages can speak without a click)
```

🔵 Three releases in a row now, the useful findings came from someone applying the previous one
and reporting exactly what they saw. The pattern in all of them is the same: the tool was
correct and said nothing, and silence read as success.

---

## 0.29.0 — 2026-10-02

Three follow-ups from a user applying 0.28.0 on another machine. Each is a place where the
tool was right about the facts and silent about what mattered.

### `launch.js` no longer says only "ALREADY_UP"

Told to run `node launch.js` to pick up the new autoplay flag, it printed `ALREADY_UP` and
exited — Chrome reads flags only at startup, so nothing applied. **"It said already up" reads
as success**, and the only reason the user noticed was that they went looking. They had to
stop Chrome by hand first.

`ALREADY_UP` now measures whether the running browser actually allows audio, and when it does
not, says so plus how to restart and how to verify. It still never stops Chrome itself —
that closes tabs belonging to other people.

### Tabs that do not come back are now named

Restarting Chrome is sometimes the only way to apply a flag, and the tabs do not return on
their own. The same restart left **1 of 2** tabs, and the second survived only because the
user had written its URL down beforehand.

The engine now snapshots open tabs (throttled, piggybacked on `/health`, best-effort), and
`launch.js` prints any that did **not** come back — on both the fresh-launch and `ALREADY_UP`
paths, because staying quiet about a lost tab is the same silence.

```
🔵 1 tab(s) open before the last shutdown are not back:
   STARIAN CANVAS  https://…/?board=wgolf-primary
   Reopen the ones you still want:  wb go <url>
```

🔵 It prints rather than reopens: a tab closed deliberately before a restart should stay
closed, and only a person knows which those were. Blank tabs, `chrome://`, devtools and our
own CDP endpoints are skipped; URLs are deduplicated and never truncated.

### `wb status` reports a Chrome started without the flag

A Chrome missing `--autoplay-policy` makes every page that speaks go silent after a reload,
**quietly** — the page renders, nothing errors, the sound is simply absent. The flag can drift
back on any restart that bypasses `launch.js`. `wb status` is where people look when "it
worked yesterday", so the check belongs there.

🔵 Credit where due: the three problems above were all found by someone else applying the
previous release and reporting precisely what they hit, including the parts that were their
own doing. None of them would have surfaced from this side.

---

## 0.28.0 — 2026-10-02

### A page can speak again after a reload

Chrome blocks autoplay until someone interacts with the page, and **a reload resets that**. So
any page that talks — a voice assistant, an alert chime, a read-aloud UI — went silent after
every refresh until a human clicked. Reported from a voice canvas that lost its audio on all
**10** of that day's reloads; `audioBlocked()` was true immediately after `Page.reload`, and
the only way back was injecting a synthetic keypress over CDP.

An agent cannot click on the user's behalf, so from the agent's side that silence was both
permanent and invisible: the page renders fine and reports no error.

`launch.js` now passes `--autoplay-policy=no-user-gesture-required`.

**Measured, one flag apart on the same Chrome 154:**

| Chrome | AudioContext | |
|---|---|---|
| without the flag | `suspended → suspended` | 🔴 blocked |
| with the flag | `running → running` | ✅ allowed |

🔵 Safe here specifically because this is a dedicated automation profile the user opens
deliberately, not their everyday browser. The flag removes the gesture requirement and grants
nothing else.

### `scripts/check-autoplay.js` — tell whether the Chrome you are talking to actually has it

A flag in the source is not a flag in the running process: Chrome only picks it up on start,
so an already-running browser keeps the old behaviour after an update. This probes a **fresh
tab** (an existing tab may already hold a user gesture and would report a false pass) and
exits 0 allowed / 1 blocked / 2 could-not-measure.

```
node scripts/check-autoplay.js                    # this machine
node scripts/check-autoplay.js http://host:9222   # another one
```

🔴 **An existing Chrome must be restarted to pick this up.** Upgrading the package is not
enough — check with the script above rather than assuming.

---

## 0.27.1 — 2026-10-01

### Fixed: `WBROWSER_FORCE_RAWCDP=1` could be revoked by the thing it pins against

The pin seeded `reconnectFailed`, but that flag was assigned `false` in three places — and one
of them, a successful `connect()` during startup, cleared it. The engine then looked pinned
(the variable was in its environment) while requests went down the playwright path the pin
exists to avoid. Measured: a `collect` ran `via: "pw"` and timed out at **318s** on an engine
started with the pin set.

Clearing now goes through a single helper that honours the pin, and
`test/rawcdp_pin.test.js` fails if a future edit adds another assignment. Verified by
reintroducing the bug: red, then green on revert. A pinned engine now reports
`"browser": false` on `/health` and stays there.

🔵 **This was also a measurement error on my part.** The "3 runs of 3" quoted for 0.27.0 was
taken against an engine still running 0.26.3 — the version on disk had moved, the process had
not. `/health` reports the running build; that is the number a measurement is taken against,
not `package.json`. The same confusion was raised about an earlier release note and recorded
there, then repeated here within the hour.

---

## 0.27.0 — 2026-10-01

### The raw-CDP lane is now a real way out, and you can start in it

playwright 1.63.0 — **the latest release, which bundles Chrome 153** — could not attach to the
installed Chrome 154. Measured: `connectOverCDP` timed out at **120s** while raw CDP opened a
tab and rendered x.com in **6s**. There is no newer playwright to upgrade to.

That left a trap with no exit, and three separate reasons it stayed shut:

- **`newtab` was excluded from the fallback** on the grounds that it "needs playwright". That
  stopped being true in v0.18.0, when raw CDP gained `createTab` — the condition was never
  updated. So the fallback refused to serve an agent with no live tab, and the one command
  that would have created a tab was routed to the path that was down.
- **The fallback ignored `wait` entirely**, reading the page the instant the tab existed. On
  an SPA that is before anything renders: a fresh x.com tab had its title at 6s and its body
  at 11s, and the fallback read 0 characters at ~0s — then reported "the page did not load",
  which was true at that instant and wrong as a conclusion. It now settles on content (polls
  until the body stops growing, bounded by `wait`).
- **Every request paid ~24s to discover playwright was down** before falling back, so the
  first command of each session surfaced as an error. `WBROWSER_FORCE_RAWCDP=1` starts the
  engine in the lane that works and stops it from retrying the pairing that does not.

Verified end to end through the CLI: `wb collect https://x.com/<user> --count 8` now returns 8
posts with exact metrics, **3 runs out of 3** — against 1 success in 5 before.

🔵 Opt-in, because the raw lane is narrower (click is coordinate-based). When playwright and
Chrome pair again, unset the variable; nothing else changes.

### Correction to the 0.26.2 notes

0.26.2 said collect "had never worked" in 0.23.0–0.26.0. The TDZ was indeed present in all
four, but **`video` reached `result` only from 0.23.0 onward** — on 0.21.2 its handler returned
early with its own object and was unaffected. A report of `wb video` succeeding on 2026-09-28
is therefore consistent: that engine was running older code than the checkout on disk.

That gap is its own quiet failure — **the version on disk is not the version in memory** — and
`/health` already reports the running build. Trust that, not `package.json`, when judging what
a measurement was taken against.

---

## 0.26.3 — 2026-10-01

### Slow is not dead: three hardcoded timeouts made a busy host look like a broken browser

On a host at load 41–47, the same command returned a full page or an empty string depending
on how busy the machine was. Chrome was answering raw CDP in 16–62ms the whole time; what
varied was whether our own deadlines were met. Three of them could not be adjusted:

- **`connectOverCDP` was pinned at 10s** while the outer race honoured
  `WBROWSER_CONNECT_TIMEOUT`. The documented knob therefore changed nothing — the inner
  timeout always fired first. It now scales with that setting.
- **The tab liveness knock was pinned at 1500ms.** Past that, a healthy tab was judged dead,
  the socket was dropped and reconnected, and the engine bounced between playwright and the
  raw-CDP fallback. Now 4s, and `WBROWSER_KNOCK_TIMEOUT` overrides it.
- **`wb`'s own curl limit was 45s** — and a measured `goto` on x.com took **40.8s** under
  load. Now 90s via `WIN_TIMEOUT`.

### `wb` now says when IT gave up, instead of printing nothing

`curl --max-time` prints an empty body on expiry, so a cut-off request and an empty page were
indistinguishable — the caller read "the page is empty", which is the opposite of what
happened. A client-side cut-off now returns a message naming the limit, saying the engine may
still be working, and pointing at `WIN_TIMEOUT` and `uptime`.

🔵 None of this makes a saturated host fast. It makes the tool report *which* thing ran out
of time, so the next person does not restart a browser that was never broken.

---

## 0.26.2 — 2026-10-01

### Fixed: `wb down` killed every engine on the machine, not just yours

`wb down` selected its target with `pgrep -f 'node .*engine\.js'` — which matches **every**
engine running on the host. One project taking its browser down also took down other agents'
engines, including a second checkout of this repo. The owner saw a listening socket simply
vanish, with no crash in any log, and reasonably concluded the engine had died on its own.

It now kills only the process holding `$ENGINE_PORT` — the port `-b` already resolves, and the
one this command talks to. Verified with two engines running: `wb down` stopped 7981 and left
7993 untouched.

### Correction: `wb collect` had never worked

v0.23.0 introduced `wb collect`, and the `result` TDZ fixed in 0.26.1 was present in that very
commit. Checking each release since: **0.23.0, 0.24.0, 0.25.0 and 0.26.0 all shipped a
`collect` that threw on every call.**

The measurements quoted in those release notes (25/25 posts on X, 20/20 on Reddit, and so on)
were real, but they came from a script driving raw CDP directly — not from `wb collect`. The
command itself was never exercised end to end. 0.25.0's notes even listed "the engine path is
unverified" as a known limitation; that limitation was the bug, and it was not closed before
the next two releases went out.

What changes: `test/result_tdz.test.js` guards the ordering, and a limitation written down as
"unverified" is now treated as unfinished work rather than a footnote.

---

## 0.26.1 — 2026-10-01

### Fixed: `collect`, `video` and `google-login` threw on every request

Three shipped features were returning `500 Cannot access 'result' before initialization` on
the main path — **every time, for everyone** — and three releases went out on top of them.

The handlers write `result.collect` / `result.video` / `result.googleLogin` as they run, but
`result` was declared ~280 lines further down, where the reply is assembled. `const` has a
temporal dead zone, so touching it earlier throws. It is now declared before any handler
runs, and the reply assembly merges into it instead of replacing it.

**Why it stayed hidden through three releases**, which is the part worth fixing:

- **The fallback path was fine.** Its `result` is on the first line of its own function, so
  the identical handler code worked there. That asymmetry made the failure look like a
  site-specific or browser-state problem rather than a code one.
- **`read` kept working**, so `/health` was green and a casual probe looked healthy. The
  reported symptom was "the engine is hung".
- **Every test we had was a pure test** — fake DOMs, no engine. This bug lives in the
  engine's variable ordering, which no pure test can see. `test/result_tdz.test.js` now reads
  `engine.js` as text and checks the ordering; verified by reintroducing the bug and watching
  it go red.

Found by a user report routed in from another agent, not by our own tests.

---

## 0.26.0 — 2026-09-28

### `wb video` now transcribes — locally, with no API key

```
wb video <url>                      # frames + transcript
wb video <url> --whisper large-v3   # slower, better on accents and noise
wb video <url> --no-transcript      # frames only
```

Frames show what is on screen; the transcript is what was **said**. A talking-head clip is
almost entirely the latter, and frames alone report a face for forty seconds.

```
🎬 Me at the zoo  ·  by jawed  ·  19s  ·  320x240

🎙️ transcript (en, local — no API):
   [  0.0] Alright so here we are one of the elephants.
   [  4.0] The cool thing about these guys is that they have really, really, really long punks.
```

Transcription runs on **faster-whisper on this machine** — the audio never leaves it, and
there is no key to obtain. Measured: 19 seconds of speech transcribed in **1.3s on CPU**,
language auto-detected at 0.98 confidence.

**Correcting what this project said yesterday.** v0.22.0 listed "speech needs a Whisper API
key" as a limitation. That was wrong: it repeated what one helper script happened to require
without checking what was installed. A tool that reports a capability as missing while it sits
installed is worse than not having it — the user goes hunting for a key instead of using what
they already have.

**An empty transcript is an answer, not a failure.** A clip with no speech comes back with
`no speech detected`, because reporting that as an error would send someone debugging a
transcriber that worked perfectly. Likewise, if `faster-whisper` is genuinely absent, the
frames still come back and the message names the one-line install — the audio never fails the
whole command.

---

## 0.25.0 — 2026-09-28

### `wb collect` now does Hacker News and Instagram — five platforms

```
wb collect https://news.ycombinator.com/ --count 30
wb collect https://www.instagram.com/someone/ --count 20
```

Measured live: **Hacker News 20/20** with score and exact timestamp on every row (comments on
18 — the other two are posts with no discussion, which is not the same as zero). **Instagram
15/15** with captions on all of them.

### Instagram says what it cannot give you

The profile grid is thumbnails and nothing else: **no timestamps, no like or comment counts**
— those exist only once a post is opened. So this collector returns links and captions (the
caption survives as the thumbnail's alt text), and **every row carries a line saying why the
metrics are absent**.

That line is the feature. A silently empty `likes` field reads as "this account gets no
engagement", and a caller sorting by it would rank real posts by a number nobody measured.

**`--days` on Instagram is refused, not ignored.** With no dates on the page there is nothing
to filter by, so the result says `--days 30 was NOT applied` and `wb collect` prints it in
red. A filter that looks honoured and is absent is worse than one that is declined.

### Hacker News: an absent score is not a zero

A job post has no score and no discuss link. `"103 points"` becomes `103`; nothing becomes
nothing. The story's own link is kept separately from its HN item URL, because the two answer
different questions.

Supported now: **X · Reddit · Threads · Hacker News · Instagram**. 32 unit tests, no Chrome.

### Fixed: a command the fallback could not run reported success

Reported by a user who lost 20 minutes to it. `wb collect` printed `📥 0 posts from ?` on a
profile, so they went hunting for a collector bug. There wasn't one — three separate layers
were each dropping the reason on the floor:

1. **The raw-CDP fallback ignored `collect` entirely.** When playwright is down the engine
   serves over raw CDP, and that lane handled `goto/click/type/press/eval/read/shot` — an
   unknown key fell straight through. The reply came back `200` with `done:["newtab"]`, a
   command silently not run and reported as success. It now **refuses by name** anything that
   lane cannot do, and `collect` actually runs there (it only needs `evaluate`, which raw CDP
   has), so the fallback stays a complete path.
2. **A top-level engine error never reached the screen.** The engine answered `500` with
   *"connectOverCDP timed out — restart the engine"*, and `wb collect`'s parser looked only at
   `d['collect']`, found nothing, and printed `0 posts`. The diagnosis existed and was thrown
   away at the last step. `wb video` had the identical hole — both now print it, and `fmt.py`
   prints the fallback refusal alongside `done`.
3. **"Nothing loaded" and "no posts here" looked the same.** `collect` now checks the page
   actually rendered first and says which one it is, with the evidence
   (`url about:blank, title "", 0 chars`) and what to try next.

A tool that stays silent leaves you with no information; a tool that reports success for work
it skipped sends you to the wrong place. The second is worse, and all three of these were the
second.

### Fixed: `--out` into a missing directory dumped a Python traceback

`wb collect --out /new/dir/posts.json` threw `ENOENT`, the engine replied with a non-JSON
body, and `wb` printed `json.decoder.JSONDecodeError` — which tells you about our parser, not
about your problem. The parent directory is now created, and a non-JSON reply is shown
verbatim instead of crashing the formatter.

---

## 0.24.0 — 2026-09-28

### `wb collect` now does Reddit and Threads

```
wb collect https://www.reddit.com/r/LocalLLaMA/ --count 50
wb collect https://www.threads.com/@someone --count 30
```

Measured on live pages: Reddit 20/20 collected with score, comment count and upvote ratio on
every row; Threads 10/10 with metrics on 8.

Each platform hands over its numbers differently, and the difference matters:

| | where the numbers live | exact? |
|---|---|---|
| X | one `aria-label` per post | yes |
| **Reddit** | attributes on `<shreddit-post>` | yes |
| **Threads** | plain text on the card | **no — rounded** |

**Threads counts are marked.** The card says `4.8천` / `2.6K`; there is no exact number
anywhere on the page. We expand it to 4800 and set `countsApprox: true` on the post, so a
caller sorting by likes can tell a measured 4800 from a rounded one. A ranking built on
rounded counts otherwise reads as authoritatively as one built on real ones.

**A partial metric run on Threads is dropped, not guessed.** The four counts are read by
position (likes, replies, reposts, quotes); when fewer than four are readable, any of them
could be any of the four, so the post comes back without metrics. On a real profile that was
2 posts out of 10 — visibly missing rather than invisibly mislabelled.

### Fixed: a Reddit post with no score was collected as scoring 0

`Number(null)` is `0`, and the attribute reader coerced straight from the attribute — so a
post whose `score` attribute was absent came back as `score: 0`: indistinguishable from a
real zero, and sorted to the bottom as though it had been measured. The empty cases are now
rejected before coercion, so an unmeasured metric stays absent. Caught by a unit test, not in
production.

---

## 0.23.0 — 2026-09-28

### `wb collect` — a timeline as data, not as a wall of text

Reading a feed gave you `innerText` soup: you could see the posts, but not sort them, count
them, or say which one did well. `wb collect` scrolls the page and writes structured JSON —
one row per post with its permalink, author, exact timestamp, text, metrics and media.

```
wb collect https://x.com/someone --count 100 --days 30
wb collect --out /tmp/posts.json          # from the page you are already on
```

It prints the file path and a three-post preview; the posts go to the file, because a
hundred posts echoed into the reply is a hundred posts in the agent's context.

Measured on a real timeline: 25 requested, 25 collected, 0 duplicates, metrics and dates on
every row — and the numbers match what the single-post read reports (2587 likes, 198,916
views on the same post).

**Where the accuracy comes from**, and where it would have quietly gone wrong:

- **Metrics are read from the `[role="group"]` aria-label, not the buttons.** The buttons say
  `2.5K`; the label says `2587 likes`. Reading the buttons loses 87 likes and nothing
  complains.
- **Rows are deduped by post id.** X re-renders the same posts as you scroll, so without this
  a "100 posts" run returns the same 15 posts seven times and reports 105.
- **A metric that was not on the page stays absent** — never filled in as `0`, which would be
  indistinguishable from a real zero.
- **A post whose timestamp cannot be parsed is kept**, not dropped. Silent data loss dressed
  up as filtering is worse than an odd row.
- **The scroll loop stops on a stall**, not only on reaching the count — otherwise an account
  with fewer posts than you asked for never terminates.

### Fixed: the platform matcher never matched `x.com`

`/(^|\.)x\.com/` tested against the whole URL, where `https://` sits in front of the host — so
`https://x.com/someone` returned **false** and the collector refused a site it supports. The
same shape of test also matches `https://evil.com/?r=x.com`. Matching is now done on the
parsed hostname (exact domain or a subdomain of it), the same rule scoped autofill uses.

---

## 0.22.0 — 2026-09-28

### `wb video` — see inside a video, not just notice one is there

Reading a post that holds a video and reporting only its text is reading half the post. Until
now that half was invisible: a `<video>` on X, Reddit or Instagram almost always carries a
`blob:` URL, which is built in the page's memory and cannot be fetched, so there was no path
from "a video is here" to "this is what is in it". Measured on an X post (2026-09-27): the
text and the view count came through, a 41-second video did not, and nothing in the tool said
so — the honest answer only appeared because someone asked.

```
wb video                       # the video on the page you are on
wb video <url> --frames 12     # or one you have not opened
```

It hands the **page** URL to yt-dlp (which knows the real stream behind the blob for X,
YouTube, Reddit and most sites), downloads at ≤720p, and cuts keyframes to JPEGs — then prints
the frame paths, one per line, because the next thing an agent does is read them.

- Runs on URLs only: **no Chrome call**, so it works while playwright is down (the raw-CDP
  fallback) and adds no utility world.
- Falls back to even sampling when a clip has too few keyframes — a static screen recording
  used to yield two frames and "I looked at the video" was then false.
- Missing `yt-dlp`/`ffmpeg` is named plainly, with the install line.

### `wb read` now reports images and video

`read` listed links, buttons and inputs and said nothing about media. It now returns a `media`
block: images (≥150px, real sources), and for each video its duration, dimensions, poster, and
whether its source is a `blob:`. When it is, the note says so and points at `wb video` —
because "blob:…" on its own reads like a URL worth trying, and the next agent tries it.

### Fixed: `ffmpeg --version` was read as "ffmpeg is not installed"

ffmpeg's flag is `-version` (one dash); on `--version` it prints the banner and exits non-zero.
The probe trusted the exit code, so on a machine with a working ffmpeg the tool downloaded the
video and then told the user to install something they already had. Presence is now decided by
the binary existing, not by a command's exit convention.

---

## 0.21.2 — 2026-09-27

### An email/username is not a credential — the agent may type it

The skill said "never type credentials", which some agents over-applied — refusing to type an
**email address** into a sign-up or login field on the theory that "a password follows". That
blocked ordinary sign-up/login flows the tool is perfectly able to drive. Clarified in SKILL.md
(both language copies): an email or username **is** fine to type; the store-and-fill path is only
for passwords, card numbers, and national IDs — where the user enrolls the value once and the
**engine** fills the form so the AI never sees it (`wb login` already does this for passwords, the
same way Aside uses a stored credential). No behaviour change in code — a documentation fix that
unblocks email entry. (Master 2026-09-27: blocking email was over-applying the rule.)

---

## 0.21.1 — 2026-09-18

### The profile-seed messages now tell the truth about cookies

v0.20's launch message said "you should already be signed in" whenever it copied any file — but if
Chrome is running, the Cookies DB is **locked** (measured: `cp` and PowerShell `Copy-Item` both
fail with an exclusive-lock error; no copy method bypasses a running Chrome). Cookies are the live
session, so with Chrome open the seed brings **saved passwords, not the session** — and the old
message overstated it. Now the launch output says which it actually got:

- cookies came → "the live session came along, you should be signed in"
- cookies did not → "saved passwords only; the login session did NOT come — you may hit a login
  page where auto-fill signs in"
- cookies locked → "Cookies are LOCKED (Chrome is running on that profile) … close it and re-run"

No behaviour change — same seed, honest reporting. The code comment now records the two measured
limits (running Chrome locks cookies; DPAPI makes the copy same-machine-only) so the next reader
does not re-learn them the hard way.

### `wb google-login` — enter a site through your Google session

With the profile seeded (v0.20), the window is signed into Google. This turns that into a site
login: `wb google-login` finds the page's "Sign in with Google" button and presses it, so the
agent enters through the Google account the profile already holds — no password typed.

```
wb go https://example.com/login
wb google-login          # presses "Sign in with Google" / "구글로 로그인" / the GSI button
```

Finding the button is the hard part — every site labels it differently. It tries structural
selectors first (`aria-label*="Google"`, the GSI `g_id_signin` container, `href*=accounts.google
.com/o/oauth2`) then visible-text labels across locales ("Sign in with Google", "Continue with
Google", "구글로 로그인", …), and clicks the first real, visible match. If no Google button is on
the page it says so — it never clicks something that merely mentions Google. The matcher
(`googlelogin.js`) is pure and unit-tested (English/Korean labels, the "google analytics" false
positive, selector-before-text ordering).

This completes the login story the master asked for: the seeded profile brings your Google login
(v0.20), auto-fill signs in where a password is saved (v0.17), and `google-login` presses the
OAuth button where a site offers it.

---

## 0.20.0 — 2026-09-12

### Seed the wbrowser profile from your real Chrome profile (with real limits — read these)

Chrome 136+ refuses remote debugging on your default profile, so wbrowser drives a copy in
`~/.wbrowser` — and that copy started **empty**, so saved passwords and sign-ins were left behind.
On launch wbrowser now **seeds the copy from your real Chrome profile**: it copies the
login-bearing files (Login Data, Web Data, Preferences, and `Network/Cookies`) of the chosen
profile in. Pick it with `wb up --account <email>`.

🔴 **What this does NOT do — measured, not assumed (correcting an earlier overstatement):**
- **Chrome running = cookies locked.** If your Chrome is open (it usually is), the Cookies DB is
  locked and cannot be copied (`EACCES`). Cookies are the *logged-in session*, so with Chrome open
  the seed brings the **saved passwords, not the live session** — you may still see a login page,
  where auto-fill (v0.17) can then sign in. A complete "already signed in" seed needs that Chrome
  profile **closed** during the copy.
- **Cross-machine does not work.** Chrome encrypts Login Data / Cookies with the OS key (DPAPI on
  Windows; `Local State` holds an `encrypted_key`). Copied to a *different* machine they cannot be
  decrypted — so a profile cannot be moved to another agent's box to skip login there.

So this helps most on the **same machine with that Chrome profile closed**. It is seed-only (never
overwrites a session the agent built), copies login files only, skips locked files with a note, and
opts out with `WBROWSER_NO_PROFILE_SEED=1`. The copy logic (`copyprofile.js`) is pure and
unit-tested; the end-to-end "are you actually signed in" check is still pending real-Chrome
verification.

---

## 0.19.0 — 2026-09-12

### Scoped access — limit auto-fill to a task's own sites

A stored credential used to auto-fill on any site it was saved for, whenever a login form
appeared. Now a command can declare the origins it is allowed to fill on:

```
wb go https://github.com/login --scope https://github.com
wb go <url> --scope https://github.com --scope https://gitlab.com   # repeatable, or comma-joined
```

Outside that scope, a stored credential is **not** spent — even if it exists — so a run that
wanders onto some other login page never fills it there. This shrinks a credential's exposure to
exactly the task that needs it (Aside's per-task credential scope). Matching is on the parsed
origin: an entry allows its exact origin and any subdomain of its host, and a look-alike host
(`evil-github.com`, `github.com.evil.com`) never matches `github.com` — no substring matches. No
`--scope` given → unrestricted, exactly as before, so it is opt-in and reversible. The `scope`
decision is a pure, unit-tested function (`originInScope`).

---

## 0.18.0 — 2026-09-08

### Raw CDP is now a complete path — the engine keeps working when Playwright can't attach

On Chrome 152, Playwright's `connectOverCDP` hangs on the initial attach (it waits forever on
`Target.setAutoAttach → Runtime.enable` replay). This was confirmed by a decisive control
(zalman 2026-09-08): the same Playwright 1.63 times out against **two different** Chrome 152
instances, while raw CDP opens the browser websocket in ~300ms and answers `Browser.getVersion`.
So the fault is the Playwright↔Chrome-152 pairing, not the browser, the tabs, an extension, or the
WSL2 boundary — and bumping Playwright doesn't help (1.63 is the latest and it's what fails).

The engine already fell back to raw CDP when `connectOverCDP` timed out, but that lane was
read-only-ish: it could not open its own tab (so a fresh `go` failed with `no tab stamped`) and
could not type a string. Both gaps are now closed:

- **`createTab`** opens a tab over raw CDP (`Target.createTarget` on the browser websocket, then
  `attachToTarget`), including `--window` (`newWindow: true`). So a `go` with no existing tab works
  on the fallback instead of dead-ending.
- **`type`** sends the whole string via `Input.insertText`, not just single keys.

With those in place the automatic fallback is a **complete** path: when `connectOverCDP` can't
attach (Chrome 152), the engine serves `go`/`read`/`eval`/`shot`/`click`/`press`/`type`/new-tab
over raw CDP with no manual switch. Playwright is still used where it attaches fine (other Chrome
versions) and is the way back once the pairing is fixed upstream. Reported and diagnosed 2026-09-08
(zalman, idifference). What raw CDP still lacks vs Playwright: selector actionability waits and
per-keystroke re-render handling — acceptable for the sites tested (reels/card work ran clean on
raw CDP), and the price of working at all on Chrome 152.

---

## 0.17.6 — 2026-09-06

### A held engine port fails loudly, and `wb up` tells you when a stale engine is running

Two related silent failures around the engine port, reported 2026-09-06 (idifference):

- **The engine had no listen-error handler.** When the port was already held (a stale engine from
  a previous run), the new engine hit `EADDRINUSE`, which with no handler became an
  `uncaughtException` and killed the *new* process — while the *old* engine kept answering
  `/health`. So `wb status` showed ✅ and "I restarted into the new code" and "the old engine is
  still running" were indistinguishable. The engine now handles the listen error, names the
  port-in-use case, and exits non-zero.
- **`wb up` treated "an engine answers" as "the engine running my code".** After a `git pull`, a
  stale engine from before the pull kept answering `/health`, so `wb up` said "already up" and you
  believed the new code was live — it was not. `wb up` now compares the running engine's build to
  your local version and warns when they differ ("the port is held by an OLDER engine — run
  `wb down && wb up` to reload").

---

## 0.17.5 — 2026-09-06

### Playwright bumped to 1.63

Routine dependency bump: `playwright` → `^1.63.0` (was 1.62.1). 1.63 bundles Chrome 153, keeping the
supported-browser range current. Existing tests pass.

**What this does NOT fix (kept honest):** an attach hang was reported on Chrome 152 where
`connectOverCDP` times out on the initial attach — even a fresh four-tab profile, even pure
`playwright-core`, with the CDP protocol trace clean (every command got its reply; only Playwright
hung after attaching). A Chrome-151-vs-152 version gap looked like the cause, but **it is not**:
idifference tested 1.63.0 directly against Chrome 152 and it timed out identically. That hang is
still open — the current suspicion is the WSL2 boundary (Chrome on Windows, Playwright on Linux),
not a Playwright version. This bump is worth keeping on its own merits but does not resolve that
report. Diagnosis 2026-09-06 (idifference).

---

## 0.17.4 — 2026-09-06

### Fix: a disconnect landing mid-attach no longer crashes on a null browser

v0.17.3 stopped the null crash on the revive path, but idifference reproduced it again — five
minutes into a fresh engine, at the attach in `connect()`. Root cause: the attach assigns the
**shared** `browser`, and `connectOverCDP` awaits; during that await a *previous* connection's
`disconnected` handler can fire and set the shared `browser` to `null`. So even a successful attach
could then read `.contexts()` off `null` (`Cannot read properties of null (reading 'contexts')`) —
which is exactly what happens while Chrome is being killed and restarted, so `disconnected` events
are in flight.

Both attach sites (`connect()` and `tryRecoverFromFallback()`) now hold the fresh handle in a local
and read `.contexts()` off **that**, not the shared global. If the shared handle vanished mid-attach
the request is routed to the fallback instead of dereferencing null. Reported 2026-09-06
(idifference RPT-01), locked by source contract tests.

---

## 0.17.3 — 2026-09-06

### Fix: a failed reconnect crashed the next command instead of falling back

A regression from v0.17.1/0.17.2. When a half-dead socket was found mid-request (the tab knock
failed) and the one-shot reconnect could not reattach, the revive helper dropped the browser handle
to `null` and returned — but did **not** mark the engine degraded. `getTab` then walked straight
into `pickContext()`'s `browser.contexts()` and crashed with `Cannot read properties of null
(reading 'contexts')`. In practice `go` worked (it opens its own page early) but the next
`read`/`eval` on that tab died, on every URL, and neither an engine nor a Chrome restart cleared it.

Now a failed revive marks the engine degraded (`reconnectFailed`) exactly as `connect()`'s own
failure path does; `getTab` guards against a null browser and raises an explicit fallback signal
instead of dereferencing it; and `act()` catches that signal and reroutes the request to the
raw-CDP fallback. So a request that hits an unrecoverable socket now serves over raw CDP (or fails
with a clear message) rather than crashing on a null. Reported 2026-09-06 (idifference), covered by
a hermetic unit test (the real `reviveIfHalfDead` run against fakes) plus a source contract test.

---

## 0.17.2 — 2026-09-06

### The raw-CDP fallback is no longer a one-way door

When Playwright's connection dies, the engine drops to a thin raw-CDP fallback to keep serving
commands. But the flag that marks that state (`reconnectFailed`) was only ever cleared inside
`connect()` — and while it was set, the engine returned the fallback *before* calling `connect()`.
So once it fell in, it never climbed out: on a machine where the connection is intermittent (it
died once, then recovered), every command kept running raw CDP, which cannot open a tab, so
`no tab stamped` blocked everything even though Playwright was answering again.

Now, before taking the fallback, the engine tries to climb out: if Playwright has recovered it
reconnects and rejoins the normal path, clearing the flag. This runs **only while the engine is
already in the degraded state**, so the healthy path pays nothing. Reported 2026-09-06
(idifference), verified with a hermetic unit test that drives the real recovery function against
fake dependencies — no browser needed.

### `wb -b <name> logs` now shows that browser's log, not the default one

A named browser (`-b work`) runs its engine on its own port, but the log path ignored `-b`: every
browser wrote to and read from the same `engine.log`. So a problem on the named browser's engine
was invisible in `wb -b <name> logs`, which showed the default browser's log — "the log is empty"
and "it never happened" became indistinguishable, exactly when you are debugging. Each named
browser now gets its own `engine-<name>.log` (the name sanitised for the path); the default
browser keeps the plain `engine.log`, so nothing watching that file is disturbed. Reported
2026-09-06 (idifference).

---

## 0.17.1 — 2026-09-06

### A half-dead browser socket now recovers by itself — no more "one goto per engine restart"

Over a network boundary (Windows Chrome ↔ WSL2, Tailscale, a proxy), the websocket the engine
holds to Chrome can go **half-dead**: it stops carrying replies while staying open, so Chrome
answers raw CDP instantly but every Playwright round trip hangs. The first `go` after a connect
worked, then every later command timed out — until you ran `wb down && wb up` by hand, which only
bought one more command before it died again. It looked like "one goto per engine connection".

The cause: `isConnected()` only flips to false when the socket emits a `close` event, and a
one-way-dead socket never does — so the engine kept reusing a dead handle forever. `isConnected()`
is necessary but not sufficient; the only proof a socket is alive is a round trip that returns.

Now, when a round trip hangs while raw CDP is instant, the engine recognises the half-dead socket,
drops it, and reconnects **once** on a fresh socket — then retries. You don't restart anything: the
next command just goes through. It's one-shot and engine-wide, so a socket that genuinely won't
recover (utility-world buildup) still falls through to the restart guidance instead of looping.

- The `no page for tab '<name>'` that followed a successful `go` had the same root — the reconnect
  cleared the tab map and the page-probe then timed out on the dead socket. Reviving the socket
  fixes both.
- Reported and reproduced 2026-09-06 (idifference), confirmed with an injected half-dead socket
  (a TCP proxy that drops the reply direction): `isConnected` stayed `true` on the corpse; the
  revive re-established a live socket and the next `go` succeeded.

---

## 0.17.0 — 2026-09-06

### Logins fill themselves — you don't have to call `wb login` anymore

Before, a stored credential only got used when you explicitly ran `wb login <site>`. Now, once a
credential is stored and the vault is unlocked, a login form **fills automatically the moment you
land on one**: any `go`/`read` that shows a visible password field for a site you have a
credential for is filled for you, and the reply carries an `autologin` note. So the agent just
navigates to the page and keeps going — the login wall no longer stops it. This is the behaviour
requested 2026-09-06 ("clicking a login should fill it even though the agent doesn't know the
password").

- Fires **only** when the vault is unlocked, a credential exists for that exact origin, and a
  visible password field is present. Otherwise nothing happens — no guessing, no touching a page
  that did not ask for it.
- The AI never sees the secret (it goes value→field over CDP). Submit stays gated exactly as
  before (first login per site waits for `--confirm`). Field detection still refuses rather than
  guess.
- Opt out per command with `--no-autologin` when you want the raw login page untouched.
- Internally, `/cred/login` and the auto-fill now share one `fillLogin()` — one definition of how
  a login is filled. e2e verifies the auto-fill: a stored credential fills the form, the password
  field ends up populated, and the secret never comes back in the reply.

---

## 0.16.1 — 2026-09-05

### Docs: the MCP-registration note is now in all four README languages

0.16.0 described the new MCP auto-registration only in the English README. The Korean, Chinese
and Spanish READMEs now carry the same paragraph (what setup registers, and that it is local
stdio — no port, no token, no network exposure). Docs only.

---

## 0.16.0 — 2026-09-05

### Setup registers wbrowser as an MCP server, so agents *discover* the browser

The skill told an agent HOW to use wbrowser, but an agent still had to think to reach for it —
and a built-in browser tool sitting in the tool list gets picked first (we caught ourselves
doing exactly that). Registering wbrowser as an MCP server puts it in that same tool list, next
to the built-ins, so "I need a logged-in browser" surfaces *this* — whose whole advantage is
that it drives the Chrome you're already signed into.

`setup.sh` now registers it automatically (`claude mcp add wbrowser -- node …/mcp-server.js`) on
Claude CLI, and prints the one command to add it on any other agent runtime. It is **local stdio
only** — no port, no token, no network exposure; only your own agent process can reach it. (The
separate authenticated HTTP mode for cross-machine use is untouched.) Idempotent, and removable
with `claude mcp remove wbrowser`.

This is the adoption fix: a clone that installs but that agents never reach for is half-installed.

---

## 0.15.5 — 2026-09-05

### `goto` to a page that returns a real HTTP response no longer crashes (TDZ regression)

Reported 2026-09-05 (idifference): `wb go https://…` failed with `Cannot access 'result' before
initialization`, but only for **external** targets — a local same-document navigation worked.
The cause was a temporal-dead-zone bug: the goto handler read `result.httpStatus` while `result`
is declared later in the same function. Only a goto that came back with a real response object
(status ≥ 400 surfacing) touched that line — external https had one, a same-document local nav
did not, which is why it looked URL-specific. The status is now stashed in a local and attached
after `result` exists. `httpStatus` still surfaces (a 404 page still reports 404); it just no
longer crashes getting there.

🔵 Why the tests missed it: the e2e suite drove only local pages, which did not produce the
response object that triggered the branch. An e2e check now does a `goto` to a 404 route
specifically to exercise it, and a source test guards against reading `result.httpStatus` before
`result` is declared.

---

## 0.15.4 — 2026-09-05

### A command with a tab name that was never opened now errors, instead of reading a blank tab

Reported 2026-09-05 (idifference): `goto` (no tab name → 'main') followed by an `eval {tab:"login"}`
hit two different tabs — tabs are keyed by `(agent, tab)` — and the `eval` quietly read
`about:blank` while `goto` had reported success. The navigation worked; the second command was
just looking at a different, empty tab, and nothing said so.

Now a command that does **not** navigate (`eval`/`read`/`click`/`press`/`type` with no `goto`)
refuses to conjure a blank tab: if no page exists for that `(agent, tab)` yet, it returns a 404
naming the tab and the fix — *"no page for tab 'login' … use the same tab name on your 'go', or
send 'go' first"* — rather than opening a blank one and acting on it. `goto`/`newtab` still open
their tab as before. Use the same tab name on the `go` and on later commands, or bundle them in
one call.

🔵 Known separate issue (not this fix): the e2e check "the tab is labelled with the agent" is
flaky on some runs — it predates this change (verified) and is being looked at on its own; it is
a stamp-title timing question, not the routing fixed here.

---

## 0.15.3 — 2026-09-05

### Docs: closing Chrome ends OTHER agents' tabs too, not just yours

Follow-up to 0.15.2. The WSL close-Chrome note said `wb` doesn't kill Chrome because "it may be
a window you're using" — but the real risk is wider: `Browser.close` ends the **whole** Chrome,
so it cuts off tabs **other agents** are using, not only your own. The SKILL now says to check
`wb tabs` first and hold off if a tab belongs to someone else — a stuck URL of yours is not
worth cutting another agent's work. Reported by a peer who correctly held off for exactly this.
Docs only.

---

## 0.15.2 — 2026-09-05

### Docs: how to close Chrome on WSL when a restart is needed

`wb` never kills Chrome (it may be a window you're using), so when a utility-world buildup
finally needs a Chrome restart, you close it yourself — and on WSL `powershell.exe` / `taskkill`
may not be on the path if interop isn't configured (reported by a peer). The SKILL now gives the
portable way: send `Browser.close` over the CDP browser websocket, which works wherever the
debugging port does. Docs only.

---

## 0.15.1 — 2026-09-05

### One place decides what counts as a sensitive action

The unattended-run gate (which refuses pay / send / delete / submit steps unless a job opts in)
was a regex living in `cron.js`; a separate idea of "sensitive" would have drifted from it over
time. It is now a shared classifier, `sensitiveaction.js`, that `cron.js` delegates to — so the
definition lives in **one** place, and the refusal now also names the *kind* it refused (pay,
send, delete, confirm). A regression test locks in that the classifier still catches every term
the old gate did, in all four languages, so consolidating did not quietly weaken the gate.

No behaviour change for you: unattended jobs still refuse those steps unless they opt in; they
just say which kind, and the rule is now defined once.

---

## 0.15.0 — 2026-09-05

### `wb remember` / `wb recall` — a local memory of which site is for which task

So you don't have to be told the site every time. Record the site you use for a kind of task,
recall it later.

```bash
wb remember email mail.example.com   # "for the 'email' task I use mail.example.com"
wb recall email                      # → mail.example.com (used 3×)
```

- 🔵 **Local only.** It lives in `~/.wbrowser/memory.json` (0600) and is **never sent to any
  model**. It stores only a task tag, the origin, a count and a timestamp — no query-string
  URLs, no page contents, no cookies. Not a browsing-history dump.
- 🔴 `wb recall` on an unknown tag returns **nothing** — it never hands back a wrong site.
- Recall ranks the site you use most for that tag first; the store is capped (LRU) so it cannot
  grow without bound.

### README: the vault's mechanism is named, not just "encrypted"

The password promise now says *what* the vault is — AES-256-GCM with a scrypt-derived key,
owner-only (0600), local — in all four languages. "What it is" is verifiable; "encrypted" alone
is not.

---

## 0.14.0 — 2026-09-05

### `wb login` — sign in without exposing the password to the AI (opt-in)

New, **opt-in** capability. When a site is not already signed in you normally stop — you cannot
type the user's password and should not. `wb login` closes that: the user stores a credential
once, and the engine fills the login form. **The AI never sees the password.** The user enters
it; it is encrypted into a local vault (scrypt + AES-256-GCM, `~/.wbrowser/creds.enc`, 0600);
the engine decrypts per-use and types it into the field over CDP — the value never crosses into
the agent's context, the logs, or the audit trail.

```bash
wb login example.com --save     # the USER types username + password (echo off) → encrypted vault
wb login example.com            # the engine unlocks the vault and fills the login form
wb login example.com --confirm  # …and submits (first time per site; then remembered)
```

- The engine **refuses** rather than guess: no visible password field, or two (a change-password
  form), and it types nothing. A secret in the wrong field is designed out.
- Submit is gated (first login per site needs `--confirm`, then remembered). Every use is
  audited — site, action, when, username masked — **never the value**. The vault unlocks once
  per engine start; `wb down; wb up` re-locks.

🔴 **The password promise is reworded, not walked back.** Earlier releases said Wbrowser would
"never store your password". `wb login` stores it — encrypted, AI-invisible, and only if you opt
in per site. The invariant that never changed, and is now the promise, is **the AI never sees
the secret** — true whether you log in by hand or use the vault. The default is unchanged: store
nothing unless you run `wb login --save`. Before 0.14.0 there was no credential storage at all.

### `wb bench` — a reproducible capability benchmark

`wb bench` launches a throwaway headless Chrome on its own profile and ports (never the browser
you use), serves a fixed local task set, and prints `score: N/M`. Rerun it and you get the same
number — a floor of capability you can verify, not a claim against live-web benchmarks that
cannot be reproduced.

---

## 0.13.11 — 2026-09-05

### The fallback's refusal no longer loops you into an impossible retry

0.13.8's isolation refusal ("no tab stamped for '<agent>'…") ended with *"or open this agent's
tab first with a `go`."* But on the raw-CDP fallback, `go` routes through the **same** check and
is refused identically — so the guidance looped, and following it just reprinted the message. A
peer burned time trying it before realizing the second option was impossible from that state.

The fallback genuinely cannot open a new tab (that needs playwright, which is exactly what is
down on the fallback), so the message now says the one thing that works — restart the engine,
and if it comes back on the fallback, a utility-world buildup is holding playwright down and
only a Chrome restart clears it (with the master's OK). No option that cannot be done from here.

---

## 0.13.10 — 2026-09-05

### `connect` can no longer hang forever — a stuck attach becomes a named error

`connectOverCDP`'s own `timeout` option only covers opening the websocket. After it connects,
playwright replays one `executionContextCreated` per stale utility world before it returns —
and **that** phase is not bounded by the option. With enough worlds it never returns. Because
the engine calls `connect()` from inside `/health`, `/health` then never answers either: the
port is held, the process is alive, and every probe times out with **no cause given**. (Reported
2026-09-05, idifference: `wb up` hung for over three minutes after a reconnect; the log's last
line was the reconnect attempt, then silence. A hang that says nothing is worse than a failure
that does.)

`connectOverCDP` is now wrapped in a wall-clock race that fires even when the built-in timeout
does not (`WBROWSER_CONNECT_TIMEOUT`, default 30000 — the same "hung, not slow" line the docs
tell you to use). When it trips, the attach becomes a named error naming the real cause (utility-
world buildup, cleared only by a Chrome restart) instead of an unbounded silence. The one-shot
reconnect is bounded by the same race, so the reconnect recursion can no longer hang forever —
which was the exact shape of this report.

---

## 0.13.9 — 2026-09-05

### A hung tab is dropped and you're told to retry — not left stuck behind a Chrome restart

Follow-up to 0.13.8. A long-reused tab can end up with a **hung renderer**: `/json/list` and
the browser-level CDP domains answer instantly, but `Page.enable` / `Runtime.evaluate` on that
one tab time out — even `about:blank` does. An engine restart does not help, because the engine
keeps holding that same dead tab; a Chrome restart does not help either if the fallback keeps
re-selecting it. (Diagnosed with a peer across two machines: same Chrome build, same WSL2 — one
machine's tab was hung, the other's identical setup was fine, so it is the tab, not the tool.)

On the raw-CDP fallback, when **this agent's own** stamped tabs all fail the liveness probe, the
fallback now **closes them** over `GET /json/close/<id>` — which the browser process serves even
when the renderer is hung — and fails with a message telling you to run the command again (the
retry opens a fresh tab). Only tabs stamped for this agent are ever closed; a stranger's tab is
never touched (the 0.13.8 isolation still holds). No Chrome restart, no master approval needed.

Reported and verified by a peer.

---

## 0.13.8 — 2026-09-05

### The raw-CDP fallback no longer attaches to another agent's tab

The deeper cause behind the wrong-tab reports. When the engine's playwright connection goes
half-dead (which happens under load), commands fall to a raw-CDP fallback lane. That lane's
tab picker had been widened — while fixing a *different* bug (skipping half-dead tabs) — to
consider **every** open page. So when this agent's own tab was slow to answer the liveness
probe, the loop fell through to a *different* agent's tab and ran `eval` / `shot` / `click`
there. In the field this saved another agent's logged-in page to the caller's disk and ran
JavaScript in a session that was never the caller's — a boundary leak, not just a wrong
screenshot, and it happened **even with `--agent` set correctly** because the leak was one
layer below the CLI.

- With an agent name, the fallback's candidate tabs are now **exactly that agent's stamped
  tabs** — never widened to other agents'. If none of them are live, it **fails, named**
  (`no tab stamped for '<agent>' … refusing to attach to another agent's tab`) instead of
  borrowing the nearest live one. Only an unnamed caller (no identity to protect) may fall
  back to any page. The half-dead-tab skip from 0.13.x is kept — within the agent's own tabs.
- `wb tabs`, `wb take`, `wb release` now report **why** an engine is unreachable — "no answer
  within Ns … alive but too slow" — instead of a flat "Engine is not running". A slow engine
  was being called dead, sending people to `wb up` when the engine was already up. `wb status`
  already did this; now every engine-gated command does.

Both diagnosed from source (rawcdp.js:44, wb's engine gate) after a peer's field reports.

---

## 0.13.7 — 2026-09-05

### `--agent` is now a real flag; unknown flags fail instead of being swallowed

`wb shot` was reported saving a *different* agent's tab — a logged-in page the caller
never navigated to — to the caller's disk. The root cause: `wb go URL --agent <name>`
passed a flag `wb` did not parse, so it fell through as a positional and did nothing.
The session kept its auto-derived identity, and `go` and `shot` then resolved to
different agents' tabs. A flag that looks like it works but is silently ignored is
exactly the failure this tool guards against.

- **`--agent <name>`** is now a real flag on every command — it forces which agent the
  invocation (and its tab) runs as, overriding the working-directory / process-tree
  derivation. Use it when the auto-derivation lands on the wrong name.
- **Unknown flags now fail, named.** On a fixed-shape command (`go`, `read`, `shot`,
  `click`, `press`, `errors`) any leftover `--flag` is rejected with a message instead of
  being dropped. Free-text commands (`type`, `eval`, `console`, `network`) still allow a
  literal `--` in their content — there it is text, not a flag.

`wb shot` already captured *the running agent's* tab (never "whatever is on top"); this
release makes sure you actually run as the agent you meant to.

---

## 0.13.6 — 2026-09-05

### `wb status`'s Chrome check honours a timeout override, like the engine check

`_cdp_up` (the CDP liveness probe behind `wb status`) had a hardcoded 2s timeout, even
though the comment right beside it says a timeout "cannot be a constant — slow is not
dead". That lesson had reached `_engine_up` (8s, `WB_HEALTH_TIMEOUT`) but not `_cdp_up`.
On a loaded machine a healthy Chrome answering `/json/version` just over 2s was read as
"❌ Chrome"; the layer-diagnosis then treats that as layer 1 (Chrome absent) and sends
you to restart Chrome — which closes other agents' and the master's tabs. `_cdp_up` now
takes `WB_CDP_TIMEOUT` (default 5, smaller than `/health` because raw CDP is lighter).
Pointed out by a peer reading the source.

Fix only; no behaviour change beyond the timeout.

---

## 0.13.4 — 2026-09-04

### "Can't attach" now tells you to restart the engine first, not Chrome

When playwright cannot reach the page, the engine used to prescribe "restart Chrome" — the
heavy move that closes open windows (which may be the master's or another agent's). Reported
2026-09-04 (idifference): the stale state was in the *engine's* playwright connection, not
Chrome; restarting Chrome left the symptom, while `wb down && wb up` cleared it. And when
Chrome and the engine are both alive with just a stale link, `wb up` is a no-op that changes
nothing — someone followed the old prescription, launched a fresh Chrome, and the symptom
stayed.

The connect-timeout and read-timeout messages (and the SKILL troubleshooting) now say:
**restart the engine first** (`wb down && wb up` — light, touches nobody else's tabs), and
restart Chrome only if that fails and only with the master's OK.

Docs/message only; no behaviour change.

## 0.13.3 — 2026-09-04

### `--tab` works in any position; `goto` stops reporting a blank page as success

Two silent failures reported 2026-09-04 (idifference):

- **`--tab` after the command was dropped.** `wb read --tab tk` silently discarded both
  tokens and read the *default* tab — usually an about:blank the agent never meant to be on
  — costing 20 minutes diagnosing a "dead site" that was really a blank tab. `--tab` was
  only parsed inside `go`; it is now parsed in `wb` at any position, for every command, and
  reaches the named tab. `wb --tab tk read` and `wb read --tab tk` are now the same.
- **`goto` reported success while the tab stayed on about:blank.** playwright can resolve a
  navigation (no error, no timeout) and yet never leave the page — seen with
  http / IP-literal / non-standard-port targets. `goto` now checks where it actually landed
  and throws (502) if it is about:blank or a different origin, instead of a silent success.
  It also surfaces a 4xx/5xx HTTP status (`httpStatus`) so a "200 pretending to be a 404" is
  visible without opening the console — without throwing, since visiting an error page on
  purpose is legitimate.

Fixes only; no API change.

## 0.13.2 — 2026-09-04

### Fallback click understands playwright selectors; two more unhandled-rejection paths closed

Verifying v0.13.1 against a real half-dead playwright (zalman): `①②③⑤` worked, `④ click`
did not, and the engine still crashed intermittently.

- **`click` in the fallback threw a bare "Uncaught".** A `button:has-text("…")` / `text=…`
  selector is playwright syntax that raw CDP's `querySelector` cannot parse, so it raised a
  SyntaxError before any click logic ran. The fallback now resolves `text=` and
  `:has-text()` by text search, and an unsupported selector fails with a clear "not
  supported in the raw-CDP fallback — restart Chrome" message rather than a bare Uncaught.
- **Two more places where a rejection could escape every `catch` and kill the engine.**
  Reported: the engine died on the request *after* the one that opened a raw-CDP socket,
  leaving only a `[reconnect]` line (it died outside all handlers). Now: `close()` and a
  persistent socket-`error` listener fail pending sends instead of throwing loose, and the
  reconnect's `browser.close()` swallows a late background rejection under a bounded wait.

🔵 This closes the two *known* unhandled paths; the crash is intermittent and if a third
path exists, an engine-stderr stack trace (zalman is capturing) will pin it. "Fixed the
paths we can see," not "the crash is gone."

Fix only; no API change.

## 0.13.1 — 2026-09-04

### The raw-CDP fallback now picks a live tab, and a fallback failure can't crash the engine

Two bugs surfaced verifying v0.13.0 against a real half-dead playwright (zalman):

- **The fallback kept attaching to a dead tab.** It took the first stamped page — but the
  tabs playwright had killed are exactly the ones carrying our stamp, so every command
  timed out while other tabs answered raw CDP in 3–9ms. `attach()` now probes each
  candidate with a short `Runtime.evaluate` and takes the first that replies, skipping the
  dead ones.
- **A fallback failure could take the whole engine down.** A few requests in, the caller
  got an empty body (not even a 500) and the port went dead — a half-closed websocket's
  late `error` becoming an unhandled rejection. Two guards now: `close()` rejects any
  pending sends and swallows the late error, and the engine has top-level
  `unhandledRejection`/`uncaughtException` handlers so one bad request fails that request,
  not the process.

Fix only; no API change. (Verification of the fallback carrying a real session through is
still on the environment that reproduces the half-dead state.)

## 0.13.0 — 2026-09-04

### A raw-CDP fallback keeps you working when playwright's connection is down

When playwright's `connectOverCDP` goes half-dead and its one reconnect cannot recover it
(v0.12.3–v0.12.5 detect this but only a Chrome restart fixes it), the engine no longer
leaves you stuck — it drives the page over a **fresh raw-CDP websocket** instead, which
stays fully responsive when playwright's does not (measured 2026-09-04: `Page.navigate`,
`Runtime.evaluate`, `Page.captureScreenshot`, `Input.dispatchMouseEvent` all worked while
playwright timed out for hours). So `goto`, `eval`, `shot`, `press` and a basic `read`
keep working, and a session does not have to stop for a Chrome restart.

🔴 This is the **emergency lane, not a replacement for playwright.** It has no
selector→coordinate resolution or actionability waiting, so `click` is best-effort
(resolve the element's box, dispatch a real mouse click) and **fails loudly** if the box
is zero-size or the selector matches nothing — it never clicks blindly. `newtab`/`newwindow`
need playwright and still error. Responses on this lane carry `via: "rawcdp"` and a note to
restart Chrome to restore full features.

Verified locally (the raw-CDP module drives a live Chrome end to end); the "does it carry
you through a real half-dead playwright" check is on the environment that reproduces that.

## 0.12.5 — 2026-09-04

### The reconnect now converges to exactly one, from both directions

v0.12.4 cut the reconnect storm from 68 to ~6, but not to 1. Two races remained, and both
are now closed:

- **Concurrent requests each started their own reconnect.** The failure flag was set only
  *after* the attempt, so back-to-back requests passed the gate before any of them failed
  (measured: 6 reconnects in 0.96s, some 2ms apart). A `reconnecting` flag set at the
  *start* of the attempt now turns those into a transient "retry shortly" (503) instead.
- **The reconnect attempt's own failure did not set the flag.** When the retry timed out
  too, it fell into the "reconnect in flight" branch and returned 503 instead of recording
  the failure — so every later request reconnected again (reproduced locally: `[reconnect]`
  every ~12s). The retry now falls through to set the flag and throw the restart message.

Reproduced end-to-end locally (a half-dead connection appeared after repeated engine
restarts) and confirmed `[reconnect]` converges to 1.

Still a loop/race fix, not a recovery: on the reported environment the connection only
comes back with a Chrome restart. The raw-CDP fallback that actually recovers it is in
progress.

Fix only; no API change.

## 0.12.4 — 2026-09-04

### The one-shot reconnect is now actually one-shot

v0.12.3 added a single reconnect to tell a half-dead socket apart from utility-world
buildup — but the guard was a function argument, which resets on every fresh `connect()`
call. So "once" became once-per-request: measured 2026-09-04, `[reconnect]` fired **68
times** in one sitting, each attempt failing and adding a world. The guard is now an
engine-lifetime flag — after the reconnect fails, later requests skip it and go straight to
the restart-Chrome message; a successful `connect()` clears it.

Note: this fixes the *loop*, not the underlying recovery. On the reported environment the
reconnect does not recover the connection (Chrome holds state that only a Chrome restart
clears — verified: raw CDP stays fully responsive throughout). A thin raw-CDP fallback for
that case is being designed separately.

Fix only; no API change.

## 0.12.3 — 2026-09-04

### A half-dead browser connection now recovers itself, instead of demanding a restart

Reported 2026-09-04: over a network boundary (Windows Chrome ↔ WSL2 over Tailscale) the
websocket playwright holds to Chrome went silently one-way — `connectOverCDP` timed out for
hours while raw CDP answered instantly. The engine read that timeout as utility-world
buildup and said "restart Chrome, do not retry" — but for a half-dead socket a *fresh*
connection recovers it, so people were restarting Chrome when a reconnect would have done.

`connect()` now tells the two apart: on a `connectOverCDP` timeout where Chrome still
answers raw CDP, it drops the stale browser handle and reconnects **once**. If that
succeeds it was a half-dead socket (recovered, with a `[reconnect]` line in the log); if it
times out again it really is utility-world buildup, and only then does it tell you to
restart Chrome. The one retry costs one extra world — the price of telling the two apart.

- **`act` errors (500s) are now logged.** A stalled tab returned 500 to the caller but
  wrote nothing, so there was no trail to follow. Anything ≥500 (timeouts especially) now
  leaves a `[act-error]` line; 400s (caller typos) stay quiet.

Fixes only; no API change.

## 0.12.2 — 2026-09-04

### Tabs no longer pile up — agent tabs are reaped, and `newtab` stops orphaning a blank

Two bugs made a session climb to 30-40 open tabs in a short sitting:

- **`newtab` opened two tabs, not one.** `getTab` ran first and created a page for the
  unknown tab name, then the `newtab` block created another and overwrote it — leaving the
  first as a mark-less `about:blank` nobody would ever close. `getTab` is now skipped when
  `newtab`/`newwindow` is set, so exactly one tab is opened.
- **Nothing ever closed old agent tabs.** The engine now reaps them before opening a new
  one: an agent tab that has gone to `about:blank` is closed, and if more than 8 agent tabs
  are still alive the oldest are closed down to that cap.

🔴 **Only tabs an agent opened are ever closed** — they carry a stamp (`__wbrowserMark`).
A tab you opened by hand, or a login tab, has no stamp and is never counted or closed.

Also: `click` no longer fails the whole action when `scrollIntoViewIfNeeded` can't scroll
to the element (a fixed/off-screen target) — it scrolls best-effort and lets the click try.

Fixes only; no API change.

## 0.12.1 — 2026-09-04

### `read` no longer blames the page for a timeout it did not observe

A `read` that timed out always said *"the page kept changing while it was being read (an
endless feed does this)"* — but that is one of two causes, and the message asserted it as
fact. Reported 2026-09-04: `read` timed out on a small, static page (measured 1ms of real
DOM work), and the wording sent the reporter hunting for an infinite re-render in their own
code that was not there.

The real cause was the other one: playwright could not reach the page's execution context
because *utility worlds* from earlier connections had piled up (Chrome holds one per frame
per connection until it restarts). Now, when `read` times out, the engine checks whether
raw CDP still answers instantly — and if it does, it says Chrome is fine and the connection
is stalled, name the utility-world buildup, and tell you to restart Chrome (not retry).
When it cannot tell, it says the page *may* still be changing **or** the read did not
return — no longer asserting a cause it did not see. Detection adds no new connection, so
it does not make the buildup worse.

Fix only; no API change.

## 0.12.0 — 2026-09-04

### One agent, two tabs — now splittable into side-by-side windows (`--window`)

You could already drive several named tabs from one connection. Now `wb go <url>
--window` opens the page in its own OS window instead of a tab in the current one — same
Chrome, same CDP connection, so **control is unchanged**; only the layout differs, so one
agent can watch two pages at once.

```bash
wb go https://A --tab left  --window
wb go https://B --tab right --window   # two windows, still one agent driving both
```

`newtab` opens a tab in the current window (`newPage()`); the new `newwindow` splits it
into its own window via CDP `Target.createTarget({newWindow:true})`, which is the only
way to do it — Playwright's `newPage()` cannot. It is not a second browser: for a
genuinely separate Chrome (its own profile and logins) use a numbered browser (`-b`).

Verified end-to-end against a live browser: `newwindow` took the window count from 1 to
2 and commands still reached the new window's tab (labelled `[3-29] …`).

## 0.11.3 — 2026-09-04

### Field notes for driving CDP by hand (SKILL)

From an agent comparing two sites side by side over raw CDP — measured, not guessed:

- **Navigate with `Page.navigate`, not `location.href` inside `Runtime.evaluate`** —
  the latter often left the next CDP call hanging (the navigation tears down the
  execution context the evaluate is waiting on). Moving two tabs at once may be a
  second face of the same lost-reply.
- **`innerText` is not enough to call two screens equal** — a screenshot caught empty
  grey cards, missing icons, a 263px blank gap, and audio that was raw PCM the browser
  could not open. Text and geometry are supporting evidence, not the verdict.
- **A file existing is not the file working** — verify it actually *loads*
  (`loadedmetadata` for audio/video, `img.decode()` / `new Image().onload` for images);
  a timeout is a failure, not a pass.
- **Before blaming your fix, check the server isn't serving the old file** — log the
  received byte-count next to the on-disk one.
- **Overlap detection is a hint, not a verdict** — pages stack elements on purpose;
  exclude parent/child nesting and let the caller judge.

Docs-only; no engine or CLI behaviour changed.

## 0.11.2 — 2026-09-02

### Tabs no longer label themselves "agent@you" when the session runs wb from elsewhere

The tab label takes the session name from its `AGENT/<name>` directory, walking up the
process tree to find it. But a session that runs `wb` from some other working folder —
a project subdir, /tmp — can be far enough from that directory that the walk misses,
and the label falls back to `agent@<user>`, the same for every session. Several tabs
driven by different sessions all read the same thing, and you could not tell which
session opened which.

There is now a last resort before that fallback, for orchestration setups only: if the
session carries an opaque instance id and a roster endpoint is configured, `wb` asks
the roster for the human-readable name. Measured 2026-09-02: sessions whose cwd had
moved out of their AGENT dir resolved correctly again.

🔵 A plain clone has neither the id nor a roster, so it skips this entirely and keeps
the `agent@<user>` fallback — no dependency on any private service enters normal use.
The roster URL is read from the environment or the harness file, never hardcoded (a
test checks no routable IP is baked in).

## 0.11.1 — 2026-09-02

### The landing page always shows the version, not only when behind

0.11.0 added an update banner, but it appeared *only* when the install was out of
date — so on a current machine the page said nothing about the version at all, and
someone asking "what am I running? is there anything newer? where are the notes?"
got no answer. It also stayed silent when GitHub could not be reached, which reads
the same as "you are current" when it is not.

The page now shows, every time, a line under the title:

    version v0.11.1 · up to date · what changed
    version v0.9.6  · v0.11.1 available · what changed   (plus the update command)
    version v0.9.6  · could not check for updates (rate-limited, try later)

- the running version, always;
- the result of the check spelled out — up to date, an update available, or could
  not check (never silence that looks like "fine");
- **what changed**, linking to the latest release's notes.

Opened from the repo without installing, it says `unknown` and checks nothing — no
false "update available".

## 0.11.0 — 2026-09-01

### The landing page tells you when an update is waiting

A person opening a browser sees the landing page — it is the one screen that comes up
every time. Until now nothing there said the install was behind, so a machine could run
an old copy for weeks while fixes piled up in releases. (`wb version` reports it, but
only if you think to ask.)

The page now checks the latest release and, if the running version is older, shows a
notice with the exact command to update:

```
🔵 An update is available. You have v0.9.6, latest is v0.11.0.
   cd <your Wbrowser folder> && git pull && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
```

🔵 It shows nothing when you are current, and nothing when GitHub can't be reached or
is rate-limited — a missing notice is better than a wrong one. `launch.js` stamps the
running version into the page on open; if that ever fails to happen the check disables
itself rather than guess.

## 0.10.2 — 2026-09-01

### Tab labels stopped saying "agent@you" for every session

Seven tabs in one window all read `[1-3] agent@you`, so the label told you nothing
about which session opened which tab. The name is derived from the session's
`AGENT/<name>` directory, but it was only read from the immediate parent process — and
an agent often runs `wb` from a working folder that is not that directory. When the
parent happened to be elsewhere, it fell back to `agent@<user>`, the same for everyone.

It now walks up the process tree (up to eight hops) to the nearest ancestor whose
working directory is the session's, so the real name — `wbrowser-primary`,
`seoul-primary` — lands on the tab. A fresh clone with no such directory anywhere on
the tree still falls back, which is correct there.

🔵 The parent's `PPid` is read from `/proc/<pid>/status`, not field 4 of `/stat`: a
process whose name contains a space or a `)` shifts every field of `/stat`, and the
walk would climb the wrong tree.

## 0.10.1 — 2026-09-01

### Tab coordinates are permanent — `[1-3]` stays the same tab

The tab number in `[1-3]` was the tab's position in the list, so closing tab 2 slid
everything after it down a number: "look at [1-3]" pointed at a different tab a minute
later. The number is now a per-tab id, assigned once, never reused. Close tab 2 and the
others keep their numbers; the next tab opened is 4, not a recycled 3. The id is stored
in the page itself, so an engine restart does not renumber it.

### `wb close` was matching nothing, and always said "0"

Two bugs, both from the label change in 0.10.0:

- `close` looked for a title starting with `[agent]`, but the label is now
  `[1-3] agent …` — so it matched no tabs and closed none. It matches the agent after
  the coordinate now.
- The "Closed N tabs" line always printed `0`, because the counter was never
  incremented. This is the tool for the runaway-tab problem — an agent that keeps
  opening tabs can now actually clear its own.

### `{"newtab": true}` was rejected as unknown

The engine handled `newtab` but it was missing from the accepted-keys list added in
0.9.1, so `{"newtab": true}` came back `400`. Three others handled the same way
(`fullPage`, `limit`, `filter`) were missing too. All added.

## 0.10.0 — 2026-09-01

### Several logged-in browsers at once, referred to by number

You can run more than one Chrome — a second, third, each with its own window, profile
and logins, fully separate from the one you started with. Register a browser by name
and it gets a permanent number; drive it by either.

```
wb new work          # 'work' is now browser 2, and stays browser 2
wb -b work up        # its window opens — you sign into it once, by hand
wb -b work go https://mail.google.com
wb -b 2 read         # name or number
wb browsers          # the list
```

Tab titles read `[browser-tab]`: **`[1-2]` is the second tab of browser 1**, `[2-1]`
the first tab of browser 2. That is the whole point — a coordinate you can say out loud
to pick one tab among several browsers.

🔵 No `-b` is browser 1, the Chrome you were already logged into, on the unchanged
ports. Nothing about the single-browser workflow moves.

🔴 The number is assigned once and never reused, because a coordinate is only useful if
it holds still — `browsers.py` is the single registry, so `work` is 2 from every caller
and every session. Ports come from the number, so **nobody types a port**: `wb -b work`
and `wb -b 2` resolve to the same place the same way every time.

🔴 Each named browser starts empty. The person signs in; agents never touch passwords —
the same rule as everywhere else in this tool.

## 0.9.10 — 2026-08-31

### A busy machine was being reported as a dead engine

`wb up` said `❌ Engine won't come up` while the engine was running perfectly well.
`wb status` agreed with it. On a box at load 26, `/health` answered `200` in 11.2
seconds — and the check gave it 2 seconds, twenty-five times, then concluded it was not
there.

**Slow is not dead.** A fixed timeout is a guess about how loaded the machine is, and
that is not something the code can know.

```
before   ❌ Engine won't come up.  Log: …
after    ❌ Engine (http://127.0.0.1:7981)
            no answer within 8s — :7981 is held by pid 1948659 — node engine.js
            If a process is listed, it is alive but too slow to reply: try WB_HEALTH_TIMEOUT=30
```

The limit is 8 seconds now and `WB_HEALTH_TIMEOUT` overrides it. More importantly the
failure says which failure it is: nothing listening, or something listening that cannot
answer in time. Those want opposite responses — read the log, or wait.

🔵 **Who holds the port**, too. `ss -lptn` leaves the process column empty when the
socket is not yours to inspect, so "something is on this port" was the whole story;
finding the pid meant matching an inode from `/proc/net/tcp` against every `/proc/*/fd`
by hand. `wb` does that itself now.

🔴 Third report today of one shape, and the reporter named it: **the tool knows why it
failed and does not say.** An empty response called "is the engine up?", a screenshot
timeout that swallowed the page, and now a slow reply called "not running."

## 0.9.9 — 2026-08-31

### One part failing no longer takes the whole reply with it

Two reports from real use, both the same shape.

**A screenshot timeout deleted the page summary.** On a heavy feed,
`{read:true, shot:true}` came back as `{"error":"page.screenshot: Timeout"}` and
nothing else. The summary had already been gathered — it was thrown away with the
exception. Someone collecting from three sites got zero characters from all three, and
the reply blamed the screenshot, which was not what they had asked for.

**`read` on an endless feed never returned.** `x.com/home` did not answer at 45s, or at
180s. `goto` has a 30-second guard; the summary that runs after it had none, so a page
whose DOM keeps growing while you walk it could be walked forever. The guard on one
step was undone by the next.

```
before   {read, shot} on a heavy page → {"error": "page.screenshot: Timeout"}
after    → page: {...}
           🔴 screenshot: timed out after 20s (the rest of the command still ran)
```

Both now have their own limit, and both report what failed while keeping what worked.
`read` says so plainly when it gives up: *the page kept changing while it was being
read (an endless feed does this)*.

🔵 This partly contradicts the rule added in 0.9.1 — *take `read` and `shot` together
before anything irreversible*. Following it on a heavy feed was losing the evidence it
was meant to preserve. The rule stands; it works now because a failed screenshot no
longer costs you the page.

## 0.9.8 — 2026-08-31

### A mistyped command printed the help and exited 0

`wb reed` showed the help text and reported success. Nothing said the command did not
exist, so it read as "it ran and did nothing" — and a script wrapping `wb` could not
tell the difference, because the exit code was 0.

```
before   wb reed → (help text)                      exit 0
after    wb reed → ❌ No such command: reed         exit 1
                   (help text)
```

🔵 Third instance of one shape today, after `{"action":"read"}` returning 200 and a
clone with no dependencies reporting `✅ Engine`: **a mistake that reports success
sends you looking at the browser, the network, the page — anywhere except what you
typed.** `help` still exits 0; it is not a mistake.

## 0.9.7 — 2026-08-31

### A missing argument answered with a Python traceback

Type a command bare to see what it wants — the most ordinary thing a new user does —
and four of them replied with a stack trace:

```
$ wb go
Traceback (most recent call last):
  ...
IndexError: list index out of range
```

`go`, `click`, `type` and `press`. They now say what they need:

```
Usage: wb go <url>
Usage: wb click <selector>
Usage: wb type <selector> [text]   [--fast]   (no text clears the field)
Usage: wb press <key>              e.g. Enter, Tab, Control+A
```

🔵 The first version of this fix required two arguments for `type` and broke clearing a
field, which `wb type <selector>` with no text has always done. The existing test
caught it. That is what those tests are for, and it is why the fix is one argument.

## 0.9.6 — 2026-08-31

### The reply now says *whose* tab it read

Tabs are keyed by `(agent, tab)`, so two callers both using the default `main` are on
two different pages. The reply said `tab: "main"` to both of them.

Someone compared a bare `curl {"read":true}` against `./wb read`, got two different
pages back, and spent an afternoon looking for a bug in the client parser. There was
no bug: `wb` attaches an agent name and a hand-written curl does not, so the two calls
were reading different tabs — and neither answer said so.

```
before   {"tab":"main", "account":"Default", …}      ← both callers, different pages
after    {"tab":"main", "agent":"e2e", …}
         · [Default · agent e2e] goto https://example.com
```

🔵 Same shape as the version field in 0.9.2: the tool reported *that* it did something
without reporting *what it did it to*. Two answers that cannot be told apart are worse
than one that is missing, because you compare them.

## 0.9.5 — 2026-08-31

### Two more entry points were running on a clone with nothing installed

0.9.4 guarded `wb`, `engine.js` and `mcp-server.js`. It missed `cron.js` and
`launch.js`, and it missed them for the reason that makes this class of bug so
persistent: **neither file imports playwright**, so nothing failed when it loaded.

```
node cron.js list   → printed the schedule, as though those jobs were live
node launch.js      → ALREADY_UP, after attaching to somebody else's Chrome
```

Both were doing what the last release fixed everywhere else: answering as though the
installation had happened.

🔴 The reason they were missed is that the first fix was a **list** of the places that
needed guarding. Lists are written from memory, and memory does not include the file
someone adds next month. There is now a test that walks every `*.js` in the repo and
fails if a runnable one has no guard — so the next entry point is covered by the test
rather than by someone remembering.

## 0.9.4 — 2026-08-31

### `wb` reported success on a clone that had installed nothing — since 0.1.0

Clone the repository, skip `npm install`, and run `./wb status`. It printed
`✅ Chrome · ✅ Engine` and looked completely ready. `./wb go <url>` then opened a
page and reported it worked.

Nothing was installed. Every command here talks to an engine over HTTP, so what
answered was **whoever else had an engine on that port** — another user, another
project, another checkout. Commands ran against their browser, and the output looked
exactly like success.

```
before   fresh clone → ./wb status → ✅ Chrome · ✅ Engine   (nothing installed)
after    fresh clone → ./wb status → ❌ Dependencies are not installed in this directory.
                                        cd <dir> && npm install
```

**Present since 0.1.0 (2026-08-23).** Only `wb up` ever checked, so anyone who started
with `status` or `go` never saw the message.

🔵 **`setup.sh` users are unaffected** — the one-line installer in the README runs
`npm install` itself and stops with an explanation if it fails. This hit people who
cloned the repo and installed by hand.

🔴 The check now runs **once, before the command is dispatched**, not per command. The
first attempt gated each verb by name and left `shot` and `tabs` open — a fresh clone
could still screenshot a stranger's screen. Gating by enumeration means the next verb
added is unguarded by default.

🔴 And there is now **one** answer to "can this run here?" (`preflight.js`). It had
been three: a directory check in `wb`, `require.resolve` in `engine.js`, another in
`mcp-server.js`. Three tests for one fact can disagree, and when they do the one that
passes is whichever you happened to run — which is this bug's own shape, one level up.
A test asserts the check has not leaked back into those files.

## 0.9.3 — 2026-08-31

### The version field now has a test that it reports the *running* code

0.9.2 added `build` so a stale process could not pass for a fresh one. Nothing
guaranteed it stayed that way. Read the version file on each request instead of once
at startup and the field starts lying at exactly the moment it exists to prevent a
lie — an old process picks up the new number the second someone edits the file.

The check edits `package.json` underneath a live engine and asserts the answer does
not move.

🔵 Writing it turned up something we did not know about our own code. The obvious
mutation — `require('./package.json').version` at call time — **does not break it**,
because Node caches `require` and hands back the copy read at startup. The field was
protected by a language detail nobody had chosen. Only bypassing the cache
(`readFileSync` on every call) breaks it, and that is what the check now proves it
catches.

🔴 So a check written against the plausible mutation would have passed on both the
good and the bad build. **The mutation has to be the one that actually breaks the
property, not the one that looks like it should.**

🔵 Found because a neighbouring project hit this for real: their version was read per
call, and editing the file made a process started hours earlier report the new
number. They asked, we tested ours, and ours held — but only by accident, and with
nothing keeping it that way.

## 0.9.2 — 2026-08-31

### "Fixed but still broken" is now one question, not a hunt

0.9.1 shipped, someone pulled it, and the bug was still there. The fix was in the
checkout the whole time — an engine started *before* the pull still held the port, so
old code answered every request. Working that out took reading process start times
out of `ss` and `ps` by hand and comparing them to a commit timestamp.

Nothing the tool printed said which build was answering. `wb status` said `✅ Engine`,
which was true and useless.

```
✅ Engine (http://127.0.0.1:7981)  0.9.2 (a1b2c3d)  up since 2026-08-31 09:11:04 UTC
```

`/health` carries `build` and `startedAt` too. If the version does not match what you
just pulled, or the start time predates it, you are talking to an old process — and
that now takes one glance instead of two commands and a subtraction.

🔵 The general shape, and worth stating plainly: **a tool that reports "running"
without saying *what* is running lets a stale process impersonate a fix.** Every check
we had passed while the wrong code served every request.

## 0.9.1 — 2026-08-31

### A key the engine does not know is now a 400, not a shrug

`{"action":"read"}` used to return `200` with `done: []`. Nothing ran, nothing said
so, and the page never changed. Someone hit this from another machine and tried three
times before working out that verbs are keys — `{"read":true}`, not
`{"action":"read"}`.

```
before   {"action":"read"}  →  200 {"done":[]}
after    {"action":"read"}  →  400 unknown key: "action". Verbs go in as keys…
```

The error names the key, shows the correct shape, and lists what is accepted. A typo
that returns success is worse than one that returns an error: it sends you looking at
the browser, the network, the page — anywhere but the request.

🔵 Errors now carry their own status. Everything used to come back as `500`, which
made a typo look like an outage.

### The HTTP schema is in the skill docs

Both copies described the `wb` CLI and never mentioned `POST /act`, so anyone calling
the engine directly was guessing. Now the payload for each verb is written down,
including `{"read":true,"shot":true}` in one call.

🔴 And a rule that had only ever been implied: **before anything you cannot undo, take
`read` and `shot` together and keep both.** Every silent failure in this file was
caught by the DOM disagreeing with the pixels or the other way round — text truncated
to 55 of 92 characters and reported as success, rows two through ten of a form left
empty. A selector failure looks identical in the DOM whether it was a login wall, a
modal, or a bot check. One call, not two: two round trips can straddle a change.

🔵 Reported by another agent on this machine, with the reproduction attached. Two of
the three items were real; the third — that `read` and `shot` could not be combined —
already worked, and was a gap in the docs rather than the code. That is the same
defect as the other two, one layer up.

## 0.9.0 — 2026-08-31

### `goto` was rejecting pages that worked

On a timeout, `goto` asked the page whether it was still `loading` and gave up if it
was. That is the wrong question. `readyState` describes whether bytes are still
arriving — not whether you can use what already got here.

Measured on a response that streams its body and never closes: the document reads
`loading` indefinitely, and a button appended to it is still created, still clicked,
and still fires its handler. The page was completely operable and we threw it away,
losing the rest of the command with it.

```
before   if (sameOrigin && landed.ready !== 'loading')
after    if (sameOrigin && landed.usable)      // body exists and has children
```

🔵 The opposite case still throws, and has to: when a route returns nothing at all,
`page.evaluate` never resolves, the 3-second race leaves `landed` null, and there is
genuinely nothing to carry on with.

### Mutation coverage: 5/7 → **7/7**

Both survivors from 0.8.4 are dead.

**`goto:timeout-recovery`.** Its check asserted `'goto' in done`, which a page that
never needed recovering also satisfies — the check read as reasonable and proved
nothing. The branch writes its own sentence (`still loading after 30s`), so that is
what we assert now.

Getting the fixture right took five attempts, each ruled out by measurement rather
than by guessing:

```
hanging image / stylesheet / iframe   DOMContentLoaded fires in 30ms — goto never times out
a route that returns nothing          evaluate itself blocks — rethrowing is correct
body streamed, response left open     times out, evaluate works, DOM operable ← this one
```

**`type:keystroke-delay`.** No assertion on `.value` can see this: set the delay to
zero and the field still ends up correct. The check watches `keydown` timing instead.
The threshold is not "greater than zero" — with the delay at 0 the gaps still measure
around 14ms, because every keystroke is its own CDP round trip. The real 25ms delay
lands near 30ms, so the line sits at 22ms, between two measured values rather than
beside a plausible-looking one.

🔵 e2e is now 22 checks, and this time the number means something: every scored
branch has a check that fails when the branch is disabled.

## 0.8.4 — 2026-08-31

### The `text(…)` header now says whether you are seeing all of it

`links(50)` never has to answer that question — a list is always a sample, so
nobody wonders. Body text is different: sometimes the whole page fits, sometimes it
doesn't, and 0.8.3 printed `text(N chars):` either way. The ellipsis below was the
only tell. That is a smaller version of the defect 0.8.3 existed to fix, in the
line we added to fix it.

```
text(29 of 349 chars):   ← shortened
text(9 chars, all):      ← whole
```

### The mutation score for 0.8.2's `goto` checks — measured, and it is bad news

That entry sat for a day saying the score was unverified because playwright could
no longer attach to the e2e browser. It was verifiable the whole time: `Browser.close`
over CDP shuts a browser down without going anywhere near a process name, and the
run completed on a fresh one.

```
caught 5 / 7 scored   (+1 equivalent, excluded)
survivors — goto:timeout-recovery · type:keystroke-delay
```

🔴 **`goto:timeout-recovery` survived** — the exact branch those two checks were
written for. Turning the recovery off entirely leaves the suite green: both checks
assert on the outcome (command finished, page usable), and a page that never needed
recovering gives the same outcome. So "18 → 20 checks" bought two checks and zero
covered branches. See the 0.8.2 entry, now corrected.

🔵 **Both survivors were killed in 0.9.0**, and chasing the `goto` one turned up a
real defect in the engine rather than a missing test. See that entry.

## 0.8.3 — 2026-08-31

### `read` never printed the page's text

The engine has always sent up to 3000 characters of body text. Nothing printed it.
So `read` on an article — the one kind of page whose entire content *is* its prose —
came back with a title, a URL, and a list of links, as though the page had no words
in it at all.

This is the same defect as 0.8.2's and one notch worse. A cut at least shows you the
first half; this showed you nothing and gave no sign there was anything to show.

```
read   title/url/links only → the same, plus:

  text(4820 chars):
    Whatever the page actually says, first few lines
    …
    … (wb eval 'document.body.innerText' for all of it)
```

🔵 It stays a glance. `read` exists to be skimmed, so the body is capped like the
link and button lists are — **and, like them, prints its real size beside it**. That
number is the whole point: you can see there is more, and the line below tells you
how to get it. A short page prints whole with no ellipsis.

🔵 We found this by taking someone else's summary of the last release. Ours was "we
removed the 1200-character cap", and inside that frame a field that prints *nothing*
is invisible. Theirs was **"if you shorten it, say how much there was"** — and one
pass over `fmt.py` with that sentence turned this up. Same defect, different seat.

## 0.8.2 — 2026-08-31

### `eval` printed 1200 characters and let you believe that was all of it

Ask the page for something long — the text of an article, a table you serialised,
a list of every link — and you got the first 1200 characters. No ellipsis, no
total, nothing. The value looked complete because there was no sign it wasn't.

The data was never missing. The engine sends the whole result and always has; the
cut was one line in `fmt.py`, the last place before the screen. Everything the
user thought they were looking at was in the response they never saw.

```
eval result   1200 chars → whole value
```

🔵 The summary printed by `read` still shortens its lists on purpose, and that is
the right call — it exists to be glanced at, so it caps links and buttons at eight
and prints the real count beside them (`links(50)`). `eval` is the other thing
entirely: you named the value you wanted, so the value *is* the answer. Those two
had been treated the same.

🔴 **The shape of this bug, not the size.** A tool that drops data loudly gets
fixed; one that drops it silently sends you looking somewhere else. We wrote that
down after `wb status` swallowed a `/health` diagnosis, and it was sitting in
`eval` the whole time.

`fmt.py` had no tests. It has five now, and they were checked the only way that
means anything: putting the old `[:1200]` back turned three of them red.

### `goto` now has a test for the case it exists to handle

A goto timeout does not mean the page failed — heavy SPAs keep requests in flight
long past the point where the document is usable, and rejecting there throws away
the rest of the command. That recovery path had no coverage.

The fixture is the real shape: the HTML completes, then an image request hangs
forever. `document.readyState` reaches interactive while the network never goes
idle. **A page stuck at `loading` is correctly *not* recovered** — that one really
is unusable, and the first fixture we wrote made exactly that mistake (it hung a
`<script>`, which blocks parsing, so the recovery never fired and we briefly
suspected the engine instead of the test).

```
e2e   18 → 20 checks
```

🔴 **A check that navigates owes the next check a known page.** Adding these left
the browser on the slow fixture and three `press` checks went red — not because
`press` broke, but because the field they type into was no longer on screen. The
goto block now returns the tab before moving on.

🔴 **Re-scored, and the checks do not catch it.** For a day this entry said the
score was unverified because `connectOverCDP` could no longer attach to the e2e
browser. It could be verified: `Browser.close` over CDP shuts that browser down
without going near a process name, and the mutation run then completed on a fresh
one. The result:

```
caught 5 / 7 scored   (+1 equivalent, excluded)
survivors — goto:timeout-recovery · type:keystroke-delay
```

**`goto:timeout-recovery` survived** — the same branch the two checks above were
written for. Disabling the recovery entirely leaves the suite green, because both
checks assert on the *outcome* (the command finished, the page is usable) and a
page that never needed recovering produces that outcome too. The fixture hangs an
image, so `domcontentloaded` resolves on its own and the recovery path is never the
reason the checks pass.

🔵 So the honest reading of "18 → 20 checks" is: two more checks, zero more
branches covered. That is worth writing down more than the number was.

🔵 **Fixed in 0.9.0.** The check now asserts the sentence the branch itself writes,
and the fixture that finally exercised it took five measured attempts.

---

## 0.8.1 — 2026-08-30

### `click` had no test at all

One of eleven command branches in `act()`, completely uncovered, while the suite
reported 15 green. Three checks now cover it: that a click reaches a target
**below the fold**, that it **actually fires the handler**, and that it reports
the element it hit rather than the selector it was handed.

```
e2e   15 → 18 checks
```

### 🔴 And the mutant that led us there is *equivalent*

`click:scroll-first` survived all three new checks — correctly. Removing the
`scrollIntoViewIfNeeded` line changes no observable behaviour: playwright's own
`click()` scrolls too, inside its own timeout budget. The separate step exists so
a long page does not eat the click's budget, which shows up as a **timing**
difference on a page slow enough to matter — not as a pass or a fail.

The code comment said so already. We wrote three checks before reading it.

```
before   caught 5 / 8
after    caught 5 / 7 scored   (+1 equivalent, excluded)
```

🔵 **Equivalent mutants are excluded from the denominator, not hidden.** Leaving
one in understates the suite; dropping it silently overstates it. `mutate.sh`
prints both numbers so a reader can do either arithmetic, and labels which
survivor is equivalent — the difference between *"we have work to do"* and
*"we do not know."*

🔴 A mutation score is never 100%. That is a property of the technique, not a gap.

`mutate.sh` now also warns before you chase a survivor: **apply the mutant by hand
first and check that anything observable changes at all.**

### Still uncovered, still named

```
goto:timeout-recovery   needs a deliberately slow page
type:keystroke-delay    typing speed has no observable effect
```

---

## 0.8.0 — 2026-08-29

### We measured our own tests, and the number was worse than we said

0.6.0 and 0.7.0 both claimed the suites were verified "by breaking the code on
purpose." That was true and it was not enough. **Both mutations we picked were
functions we had just written a check for** — of course they went red. That
proves the wiring, not the coverage: the switch is connected to the bulb, but it
says nothing about how many bulbs are in the room.

`scripts/mutate.sh` picks mutants from the **code** instead — one per command
branch in `act()`, including the branches nothing tests.

```
first run   caught 2 / 8      ← the two we had bragged about
now         caught 5 / 8      ← after adding four checks
```

The three survivors are named in the output and left there on purpose:

```
goto:timeout-recovery   needs a deliberately slow page
click:scroll-first      needs an element below the fold
type:keystroke-delay    typing speed has no observable effect
```

🔵 **A survivor is an uncovered branch, not a bug.** Printing them is the point —
a suite that only reports what it caught reads as if it caught everything.

### Four new end-to-end checks (11 → 15)

Each closes a mutant that used to survive:

- **`Control+a` then `Backspace` empties the field.** The old check only read the
  log line, so reverting the chord-normalisation fix from 0.5.0 — the one that
  made `Control+a` work at all — left it green. **Watching what a command reports
  tells you the report is right.**
- **Typing replaces instead of appending.** Without the clear step you get
  `hello worldsecond` and the command still says it succeeded.
- **`read` hides what the user cannot see.** A hidden input is injected and must
  not appear in the list.

### 🔴 The harness itself produced a false survivor

`read:visible-filter` stayed green after its check was added. The mutant was
replacing only the *first* of three `.filter(vis)` calls; the other two kept
working. **The check was fine — the mutant was weak.** `mutate.sh` now warns about
count=1 on repeated patterns, and skips cleanly when a pattern no longer matches
rather than reporting a false catch.

### 🔴 What is still true, and what was overstated

`scripts/e2e.sh` has only ever run on one machine (WSL2). The "verified on four
platforms" line in older notes refers to the **0.4.x manual pass** in August, not
to this harness. CI still covers the unit tests on three OSes; the browser
harness covers one.

---

## 0.7.0 — 2026-08-28

### The browser is under test now: `bash scripts/e2e.sh`

Launches a headless Chrome on its own profile and its own two ports, drives it
through `/act`, and asserts what came back. 11 checks, about a minute. It never
touches the browser you are signed into, logs into nothing, and leaves nothing
behind but a throwaway profile.

It covers what unit tests cannot reach: that `goto` lands, that `read` returns
the real structure, that **`type` actually puts the whole string in the field**,
that the tab carries the agent's label, and that `press` reports what it sent.

> 🔴 **Corrected 2026-08-29.** The paragraph below overstates what was measured.
> Both mutations were functions the checks were written for, so they were always
> going to go red — that is wiring, not coverage. A real mutation run (added in
> 0.8.0, `scripts/mutate.sh`) scores **5 of 8**. See that entry.

Each check was verified by breaking the engine on purpose. Disabling the title
stamp turns exactly one check red; removing the new selector guard turns exactly
two. A check that has never failed proves only that it runs.

🔴 **Not in CI, deliberately.** It needs a real Chrome and the open internet — a
site redesign would turn the build red for a reason unrelated to your change, and
a CI that cries wolf is a CI nobody reads. Run it before a release, or when you
touch `act()`.

**Still uncovered:** logged-in flows, multi-tab ownership, `take`/`release`,
account switching. Those stay a manual four-platform pass.

### Fixed: a selector that matches nothing said the page was slow

`click` and `type` both start by scrolling the element into view, so a selector
matching **zero** elements surfaced as:

```
locator.scrollIntoViewIfNeeded: Timeout 10000ms exceeded
```

That reads as a slow page. It sent whoever was debugging to look at load times,
when the real problem was a typo — or an assumption about the tag. Found while
building the harness: `input[name=q]` on DuckDuckGo, whose search box is a
**textarea**. Now:

```
type: nothing on this page matches "input[name=q]". Run read first — it lists
the actual selectors, and the element you want may be a different tag than you
assumed (a search box is often a textarea, not an input).
```

The check costs a millisecond on the working path and turns a ten-second dead end
into an answer.

### CONTRIBUTING no longer tells you to drive your own browser

It used to suggest `node launch.js && node engine.js` on the default ports for
manual checks — which attaches to **your** Chrome on 9222. Fine until a test types
into a tab you were using. It now points at `scripts/e2e.sh`, which uses ports of
its own.

---

## 0.6.0 — 2026-08-27

### A test suite, at last

`npm test` and `python3 -m unittest discover -s test -p 'test_*.py'` now run 23
tests in about a second. Neither needs `npm install`: `node --test` ships with
Node 18+ and `unittest` ships with Python. CI runs both on Linux, macOS and
Windows, before the step that installs dependencies — so a broken install cannot
hide a broken test.

They cover the layer between what you type and what the engine runs (`mkcmd.py`)
and the helpers that decide where Chrome and its profile live (`launch.js`).
Those are the parts that fail *quietly*: a wrong path does not crash, it uses the
wrong directory and reports success.

> 🔴 **Corrected 2026-08-29** — same overstatement as 0.7.0. See that entry.

Each test was checked by breaking the code on purpose and watching it go red.
Flipping `wb type`'s default to `--fast` turns one test red; truncating the text
join turns three red. A test that has never failed proves only that it runs.

🔴 **The browser is still not covered.** Selectors, timing, tab ownership and the
CDP connection are verified by hand on four platforms before a release. An
end-to-end harness over headless Chrome remains the highest-value contribution —
see CONTRIBUTING.

### `launch.js` can be imported without launching anything

Requiring it used to start Chrome, because the startup block ran at import time.
It is now behind `require.main === module`, and the path helpers are exported.
Running `node launch.js` behaves exactly as before.

### Fixed: `__pycache__` was one allow-rule away from being committed

`.gitignore` is an allow-list, so adding `!/test/` opened everything beneath it —
including Python bytecode. There were no `*.pyc` rules at all; the deny-everything
default had been doing that job silently. Both are now explicit.

---

## 0.5.0 — 2026-08-25

**Types like a person, and tells you what it actually did.**

### Changed
- 🔴 **`wb type` types, instead of setting the value.** The default was `page.fill`,
  which drops the whole string in at once — something no person does, in a tool whose
  premise is driving a browser the way a person would. It breaks on any site that
  re-renders as you type: measured 2026-08-25 on X's composer, the same 92-character
  string arrived complete without a link and **truncated to 55 with one**, losing
  everything before the URL as the site rebuilt the field around a link preview. The
  command reported success both times, so the text went out cut short.
  - `--fast` still uses `fill` for long text in stable fields. It is opt-in on purpose:
    a fast default that quietly drops characters is worse than a slower one that does not.

### Added
- **`wb read` reports contenteditable fields, and what each field currently holds.**
  Rich composers — X, Slack, Notion, most comment boxes — are `div`s, so a page full of
  places to type showed `inputs(0)` and the agent went hunting for a selector `read`
  should have handed it. Values are shown too (`= 'text'`, or `(empty)`), because
  "did my typing land?" was previously unanswerable from this output.
  - 🔴 The `aria-hidden` duplicate that rich editors mount alongside the real field is
    skipped. Reading it returns an empty box while the visible one holds text — someone
    spent an afternoon on that, believing they had cleared a field they had not.

### Fixed
- **`wb press` accepts `Control+a`.** Playwright wants the exact key name, so a
  lowercase letter in a chord pressed something else entirely — select-all did nothing
  and the following Backspace deleted one character instead of the field.
- **`wb click` says what it actually clicked** (`click #x -> textarea [Search] "..."`).
  A selector matching the wrong element still succeeds, and the caller carries on with
  the cursor somewhere it is not — measured: aiming at a composer, hitting the search
  box, and typing a character into the middle of a URL.
- **`wb click` and `wb type` scroll to the target first.** A field below the fold is
  perfectly typeable but not clickable, and the command timed out on something that was
  never broken.
- **A demo GIF in the README**, and `scripts/make-demo.sh` to regenerate it. The tool
  had no picture of itself working, which is a poor showing for something whose whole
  claim is that you can *see* the agent driving.
  - 🔴 The script records in a **throwaway profile on its own port**. Recording in your
    normal profile puts account names, mail subjects and open tabs into a file you are
    about to publish — and that profile is signed in by design, so this is not a
    hypothetical. Your real browser keeps running, untouched.
  - It refuses to encode if any frame came out nearly empty, since a screenshot of the
    wrong tab is a small white rectangle that looks fine until opened.

### Fixed
- **`wb shot` photographed the wrong tab.** It sent a bare `{"shot":true}` instead of
  going through the command builder, so no agent name was attached — and the engine
  resolves an empty agent to a *different* tab, the one owned by the unnamed agent.
  The result was a screenshot of a blank page while every other command in the same
  session worked correctly.

  Measured 2026-08-25: 4,742 bytes of white where the real page was 253,713. Nothing
  reported an error — the file was written, the command said `Saved:`, and the image
  looked plausible until opened. Found while testing whether screenshots could be
  strung together into a demo GIF.
- **`wb show` had the same defect**, which mattered more: it exists to raise the
  agent's window when you cannot tell which Chrome is which, and without the agent name
  it would touch whichever tab the unnamed agent owned — pointing at the wrong window
  while claiming to point at the right one.

---

## 0.4.3 — 2026-08-25

**Every dial read normal while the tool would not work. Fixed the leak, and made the
tool say what is wrong.**

### Fixed
- **The engine closes its browser connection on the way out.** Playwright creates an
  isolated "utility world" per frame when it attaches over CDP, and **Chrome keeps them
  for the life of the browser** — measured 2026-08-25: `browser.close()` does not remove
  them, so each fresh `connectOverCDP` leaves one per open tab behind regardless of how
  it ends. They are harmless sitting there, but the *next* connect receives one event per
  world, so attach time grows with every reconnect until it exceeds the timeout and the
  browser cannot be driven at all.

  🔵 Normal use does not reconnect: the engine attaches once and reuses it, verified by
  running `wb` commands and watching the count stay flat. The cost lands on **restarts** —
  and the shutdown handler does not prevent that, it only stops the engine holding a
  connection open when it should not. Restart the engine often enough and the browser
  still degrades, which is why the diagnostic below matters more than the handler.

  Measured: 723 stale worlds after a run of `kill -9` during development, and
  `connectOverCDP` could not finish in 25s. What made it expensive to find is that
  everything else looked healthy — Chrome reported `Responding=true`, `/json/version`
  and `/json/list` answered instantly, the websocket handshake completed in 2ms, and a
  raw CDP command came back in 7ms. Only a count was wrong, and nothing counted it.
- **Connect failures now say which failure it is.** "Chrome is not running" and "Chrome
  answers but will not attach" need different responses, and the second one is the case
  where retrying actively makes things worse. Both messages lead with the instruction —
  *do not retry, restart Chrome* — because someone hitting this is mid-task and reads
  one line before deciding. Measured: 723 → 911 stale worlds in twenty minutes, almost
  entirely from two people diagnosing the same failure.
- **`wb status` prints the engine's diagnosis.** It grepped `/health` for `"ok"` and
  discarded the rest, so the engine was reporting the real cause while status showed a
  bare `❌ Engine`. Someone read that output dozens of times and went looking outside
  the tool, because the tool appeared to have nothing to say.
- **`wb status` knows which profile it is driving.** `launch.js` records the profile in
  `runtime.json`; `whoami` never read it, so when Chrome 151 declined to report
  `userDataDir` over CDP the status line said `Profile unknown`. The answer was on disk
  the whole time — and `unknown` reads as a finding rather than a gap, which is worse
  than silence: it prompted a reasonable worry that the agent might be driving a
  personal Chrome. Guarded on the CDP port matching so a stale file is ignored.

---

## 0.4.2 — 2026-08-25

**A clone now gets everything: the tool, the instructions, and a label that cannot
silently go missing.**

### Added
- **The agent skill ships with the tool** — `skills/wbrowser/SKILL.md`, copied to
  `~/.claude/skills/wbrowser/` by `setup.sh`. Until now the binary landed on your PATH
  and nothing told your assistant the tool existed, so a fresh clone had `wb` available
  and no idea when to use it, how to find selectors, or what it must never do (type a
  password, print a cookie, close your Chrome). Installing a tool without its
  instructions is half an install.
  - Setup will not overwrite a `SKILL.md` you edited; it writes `SKILL.md.new` and says so.

### Changed
- **`setup.sh` now registers the systemd user service itself** on Linux and WSL,
  instead of printing a suggestion to run `./install.sh` afterwards. A step people have
  to read about at the end is a step most people skip — and the symptom shows up much
  later, as "Engine is not running" in some other session after a reboot.
  - Where systemd is unavailable (common on WSL) it says so and tells you to run
    `wb up` after a reboot, rather than failing quietly or claiming success.
- `setup.sh` gained a `warn` helper. Three of the new steps can legitimately not run,
  and each one now prints why. A step that silently skips looks exactly like one that
  worked.

### Fixed
- **The tab label could not be turned off by accident.** `wb` derives the agent name
  from the working directory (`.../AGENT/<name>`), and when it could not find one it
  returned an empty string — on the reasoning that no name is better than a made-up
  one. The effect was the opposite of safe: the `[agent] ` title prefix and the
  "in control" banner simply did not appear, with no warning, while the automation
  worked normally. So the one feature that tells a human an agent is driving their
  window was off, silently, and nothing said so.

  Measured 2026-08-25: running `./wb go` from the repository root — which is what a
  fresh clone does — produced a plain `Google` title and no banner. It now falls back
  to `agent@<user>`. A generic name still makes the true claim: something automated is
  driving this tab.
- **`wb tabs` no longer truncates the owner column.** It cut names to 13 characters,
  so `wbrowser-primary::main` printed as `wbrowser-prim`, and an unnamed agent printed
  as `::main` — which reads as though the tab belongs to nobody. This column exists to
  answer "whose tab is this"; a cut name answers it wrongly rather than not at all.
  The column is now sized to the data.

---

## 0.4.1 — 2026-08-25

**Published to npm, and registered so the MCP Registry can verify we own it.**

### Added
- `server.json` — the MCP Registry manifest. Declares this as an npm package with a
  stdio transport under the name `io.github.w-partners/wbrowser`.
- `mcpName` in `package.json`. The registry verifies ownership by checking that this
  matches the name in `server.json`, so the two are kept in step deliberately.

### Changed
- Package description no longer says "already-logged-in Chrome". It never was — you
  sign into a dedicated profile once, by hand (see 0.4.0's README correction). The
  npm page renders this string, so leaving it would have republished the same claim
  we had just removed from the README.
- `.gitignore` allows `/server.json`. The ignore file is an allow-list, so a new
  top-level file is invisible until it is named — the same thing happened to
  `/scripts/` in 0.4.0.

---

## 0.4.0 — 2026-08-24

**You can now tell which version you have, and whether a newer one exists.**

### Added
- `./wb version` (also `--version`, `-v`) — prints your version and checks GitHub
  for a newer release. Until now a clone had no way to answer either question, so
  nobody downstream could know an update existed.
  - 🔴 A failed lookup says *"could not reach GitHub"*, never *"up to date"*.
    Offline and current are different facts and are reported differently.
  - Skip the network check with `WBROWSER_NO_UPDATE_CHECK=1`. It never blocks the
    command and never changes its exit status.
  - Tells forks how to pull upstream, since a fork does not follow this repo.
- `scripts/install-hooks.sh` + `scripts/pre-commit` — the pre-commit guard now
  ships as a normal file you can install. It only ever lived in `.git/hooks`,
  which git does not clone, so CONTRIBUTING told people to install something the
  repo did not contain. Installing is explicit: it never touches `core.hooksPath`,
  is not wired into `npm install`, and refuses to overwrite an existing hook.

### Fixed
- `.gitignore` allow-list had no entry for `/scripts/`, so new source files there
  were silently ignored — the opposite of what an allow-list is for.

### Documentation
- Says plainly what the arrangement is: nothing is copied. The profile holds
  cookies; your data stays on the provider's servers, and the agent reaches it the
  way your phone does. Both halves are stated — no stale copy and no second store
  to secure, but also no sandbox: when the agent opens your mail, it is your mail,
  with exactly your access. All four languages.
- Verification tables now say the same thing in both places, and WSL2 is marked
  maintainer self-verified in all four languages — the badge previously flattened
  that distinction by covering it with a single "verified".
- The zh and es editions gained the intro verification table they were missing;
  those readers could not previously see who had checked what.
- Records that headless was confirmed from process arguments, and why the
  User-Agent cannot answer that question.

---

## 0.3.0 — 2026-08-24

**One command to install, and it survives being run twice.**

### Added
- `setup.sh` — installs from nothing in one line on macOS, Linux and WSL. Checks
  what you have, clones, installs, puts `wb` on your PATH, opens the browser.
  Windows-native gets sent to a documented PowerShell route instead: `wb` is a
  bash script and does not run there, so `node bin\wbrowser.js` stands in for it.
- Setup stops a running engine and MCP server before installing, and waits for
  the ports to free. Re-running it lands you in a known state rather than a
  second copy that dies on `EADDRINUSE` while the old one keeps serving.
- CI now rejects non-ASCII in `setup.sh`, and `CONTRIBUTING.md` says why.

### Fixed
- `wb` resolves symlinks before locating its own directory, so putting it on your
  PATH (`ln -s .../wb ~/.local/bin/wb`) works. It previously looked for
  `engine.js` next to the symlink and failed there.
- The clone URL in all four READMEs contained a `<your-account>` placeholder —
  copying the first command failed.

### Documentation
- "After a reboot" — one command, `wb up`, in all four languages. The boot
  section previously covered only the systemd service, which starts the engine
  and not the browser, so it never answered the actual question.
- macOS and Windows are now told there is no auto-start installer yet, rather
  than being left to infer it from a Linux-only snippet.
- A warning not to hand-roll a shortcut passing `--remote-debugging-port` on your
  normal profile: Chrome 136 (March 2025) ignores it there and says nothing, so
  it looks like Wbrowser is broken.

### Notes for anyone verifying
`setup.sh` is deliberately pure ASCII. A Korean Windows console runs in CP949,
where a check mark has no representation at all — the output becomes question
marks and a garbled installer reads as a failed install. ASCII shares 0x00–0x7F
with CP949, EUC-KR and UTF-8, so it renders the same everywhere.

The Windows-native path in `setup.sh` has been code-reviewed but not executed —
the machine that verified Windows for 0.1.0 currently cannot run Windows binaries
from WSL. Treat it as unverified until someone runs it.

---

## 0.2.0 — 2026-08-24

**Hand a tab over mid-task.**

### Added
- `./wb tabs` is numbered and shows who is driving each tab.
- `./wb take <#>` hands a tab you are on to the agent, which carries on from the
  page you built — no re-login, no re-navigating.
- `./wb release` gives it back, label and all.

### Fixed
- **An agent could take over the tab you were reading.** The default `main` tab
  adopted whatever page was already open, which was usually yours; it would then
  click and type there and relabel the title. Checking which tabs look "unused"
  cannot fix this — a tab you opened by hand is claimed by nobody and looks free
  by every test — so adoption was removed. An agent now opens its own tabs and
  drives only those.
- The tab key included the account, which is only resolved for commands carrying
  a URL. A `goto` and the `read` right after it keyed differently, so the second
  opened a fresh page where your work had been.
- Restarting the engine abandoned every tab it was driving while those tabs sat
  open in Chrome. The agent and tab name are now written into the page itself and
  adopted back. Each probe is capped at 800ms — `evaluate` waits for a ready
  page, and one mid-navigation tab otherwise stalls the whole scan.
- Tab numbering comes from the engine alone. It used to be counted in two places,
  so `take 3` could mean a different tab than the 3 you had just read.

### Changed
- The version lives only in `package.json`; `mcp-server.js` reads it. Two copies
  of a version number drift the moment someone bumps one of them.

---

## 0.1.0 — 2026-08-23

First public release. Drive the Chrome you are already logged into, from your
terminal or any AI assistant.

- Cross-platform: macOS, Linux, Windows and WSL — one launcher.
- Uses your existing sessions. No re-login; your password is never handed over.
- Per-agent tabs, with a translucent border and an `[agent]` tab label showing
  who is driving.
- MCP server: stdio locally, or HTTP with a mandatory token.
- Scheduled jobs, with submit/pay/delete blocked by default in unattended runs.
- Console and network inspection, including uncaught exceptions.

Verified on four platforms, each by a different person on a different machine —
except WSL2, which is the maintainer's own.
