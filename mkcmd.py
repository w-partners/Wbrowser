#!/usr/bin/env python3
"""Turns wb's arguments into the engine's command JSON.

Building JSON by concatenating strings in the shell breaks once quotes, backslashes,
or non-ASCII text get mixed in. A single " in a search term is enough to silently
send the wrong command.

Usage: mkcmd.py <op> [args...]
"""
import json
import os
import sys


# 🔴 Say what the command needs, in one line the person can act on. Without this a
#    missing argument came out as `IndexError: list index out of range` and a Python
#    traceback — measured 2026-08-31 on `wb go`, `wb click`, `wb type` and `wb press`.
#    Typing a command bare to see what it wants is the most ordinary thing a new user
#    does, and it was answered with a stack trace.
def need(rest, n, usage):
    if len(rest) < n:
        raise SystemExit("Usage: wb %s\n       (run `wb read` first — it lists the "
                         "selectors actually on the page)" % usage)


# 🔴 Reject an unknown --flag instead of silently swallowing it. Reported 2026-09-05:
#    `wb go URL --agent <name>` passed a flag that wb did not parse; it fell through as a
#    positional and did nothing, so the command ran under the wrong identity and `shot`
#    saved a different agent's tab. A flag that looks like it works but is ignored is the
#    silent failure this tool exists to prevent — so any leftover token starting with `--`
#    on a command that takes none is an error, named, not dropped.
#    Only called for fixed-shape commands. Free-text commands (type/eval/console/network)
#    can legitimately contain a `--` in their content, so they are never passed here.
def no_unknown_flags(rest, op):
    for a in rest:
        if a.startswith("--"):
            raise SystemExit(
                "wb %s: unknown option %r.\n"
                "       wb's own flags (--account, --tab, --agent, --browser) work on any\n"
                "       command; --window is for go. Nothing else is a flag."
                % (op, a))


def build(argv):
    if not argv:
        raise SystemExit("mkcmd: no op given")
    op, rest = argv[0], argv[1:]

    if op == "go":
        # 🔵 --window opens the page in its own OS window instead of a tab in the
        #    current one — same Chrome, same control, just split off so one agent can
        #    watch two pages side by side. --tab <name> names the tab so later commands
        #    (`wb --tab right read`) reach the same one.
        args = list(rest)
        new_window = False
        tab_name = None
        if "--window" in args:
            args.remove("--window")
            new_window = True
        if "--tab" in args:
            i = args.index("--tab")
            if i + 1 >= len(args):
                raise SystemExit("Usage: wb go <url> --tab <name> [--window]")
            tab_name = args[i + 1]
            del args[i:i + 2]
        need(args, 1, "go <url>   [--tab <name>]   [--window]")
        no_unknown_flags(args[1:], "go")   # after url; --window/--tab already consumed
        cmd = {"goto": args[0], "read": True}
        if new_window:
            cmd["newwindow"] = True
        if tab_name:
            cmd["tab"] = tab_name
        return cmd
    if op == "read":
        no_unknown_flags(rest, "read")
        return {"read": True}
    if op == "collect":
        # wb collect <url> [--count N] [--days N] [--out FILE]
        # 🔵 The URL is optional: with none, collect from the page you are already on.
        args = list(rest)
        opts = {}
        for flag, key in (("--count", "count"), ("--days", "days"), ("--out", "out")):
            if flag in args:
                i = args.index(flag)
                if i + 1 >= len(args):
                    raise SystemExit("%s needs a value" % flag)
                opts[key] = args[i + 1]
                del args[i:i + 2]
        no_unknown_flags(args[1:] if args else [], "collect")
        cmd = {"collect": True}
        if args and not args[0].startswith("-"):
            cmd["goto"] = args[0]
            cmd["wait"] = 2500
        if "count" in opts:
            cmd["count"] = int(opts["count"])
        if "days" in opts:
            cmd["days"] = int(opts["days"])
        if "out" in opts:
            cmd["out"] = opts["out"]
        return cmd
    if op == "video":
        # 🔵 `wb video` with no argument means "the video on the page I am on". An optional
        #    URL lets you grab one without navigating there first.
        url = rest[0] if rest and not rest[0].startswith("-") else True
        tail = rest[1:] if url is not True else rest
        max_frames = None
        whisper_model = None
        no_transcript = False
        i = 0
        while i < len(tail):
            if tail[i] == "--frames" and i + 1 < len(tail):
                max_frames = tail[i + 1]
                del tail[i:i + 2]
                continue
            # 🔵 Transcription runs locally (faster-whisper) and needs no API key. Bigger
            #    models are slower but better on accents and noise; base is the default.
            if tail[i] == "--whisper" and i + 1 < len(tail):
                whisper_model = tail[i + 1]
                del tail[i:i + 2]
                continue
            if tail[i] == "--no-transcript":
                no_transcript = True
                del tail[i]
                continue
            i += 1
        no_unknown_flags(tail, "video")
        cmd = {"video": url}
        if max_frames:
            cmd["maxFrames"] = int(max_frames)
        if whisper_model:
            cmd["whisper"] = whisper_model
        if no_transcript:
            cmd["noTranscript"] = True
        return cmd
    if op in ("google-login", "googlelogin"):
        # 🔵 Press the site's "Sign in with Google" button, then read where it landed.
        no_unknown_flags(rest, "google-login")
        return {"googleLogin": True, "read": True, "wait": 1500}
    if op == "click":
        need(rest, 1, "click <selector>")
        no_unknown_flags(rest[1:], "click")   # selector is rest[0]
        return {"click": rest[0], "wait": 1200, "read": True}
    if op == "type":
        # Preserve spaces in the text as-is — join all the remaining arguments.
        # 🔴 --fast is passed through so the engine can refuse it with the reason: since
        #    0.34.0 every keystroke is human-paced and there is no one-shot mode.
        args = list(rest)
        fast = False
        if "--fast" in args:
            args.remove("--fast")
            fast = True
        # 🔵 Only the selector is required — `wb type <selector>` with no text clears
        #    the field, which is a real thing people do. Do not "fix" this into two.
        need(args, 1, "type <selector> [text]   (no text clears the field)")
        cmd = {"type": {"selector": args[0], "text": " ".join(args[1:])}}
        if fast:
            cmd["type"]["fast"] = True
        return cmd
    if op == "press":
        need(rest, 1, "press <key>            e.g. Enter, Tab, Control+A")
        no_unknown_flags(rest[1:], "press")   # key is rest[0]
        return {"press": rest[0], "wait": 1800, "read": True}
    if op == "upload":
        # The engine runs elsewhere than the caller's folder — hand it absolute paths.
        no_unknown_flags(rest, "upload")
        need(rest, 2, "upload <selector> <file> [file ...]     e.g. upload 'input[type=file]' photo.jpg")
        for f in rest[1:]:
            if not os.path.isfile(f):
                raise SystemExit("upload: no such file: %s" % f)
        return {"upload": {"selector": rest[0], "files": [os.path.abspath(f) for f in rest[1:]]},
                "wait": 1500, "read": True}
    if op == "shot":
        no_unknown_flags(rest, "shot")
        return {"shot": True}
    if op == "console":
        # If a first argument is present, use it as a filter (regex)
        c = {"console": True, "errors": True, "limit": 60}
        if rest:
            c["filter"] = " ".join(rest)
        return c
    if op == "errors":
        no_unknown_flags(rest, "errors")
        return {"errors": True, "limit": 60}
    if op == "network":
        c = {"network": True, "limit": 60}
        if rest:
            c["filter"] = " ".join(rest)
        return c
    if op == "eval":
        need(rest, 1, "eval <javascript>")
        return {"eval": " ".join(rest)}
    raise SystemExit("mkcmd: unknown op %r" % op)


if __name__ == "__main__":
    cmd = build(sys.argv[1:])
    # The account comes in via an environment variable — mixed in as a positional
    # argument it becomes indistinguishable from the text.
    acct = os.environ.get("WIN_ACCOUNT_RESOLVED", "").strip()
    if acct:
        cmd["account"] = acct
    # 🔵 Attach which agent opened the tab to its title — the user has to be able to
    #    tell them apart by eye in the Chrome tab bar. If we don't pass it, no marker appears.
    agent = os.environ.get("WIN_AGENT", "").strip()
    if agent:
        cmd["agent"] = agent
    # 🔴 --tab is parsed in wb (at any position, for every command) and arrives as WIN_TAB.
    #    Attaching it here means `wb read --tab tk` reaches the named tab instead of silently
    #    dropping the argument and reading the default tab. `go --tab` already set it in
    #    build(); an env value wins only if build() did not, so an explicit go --tab is kept.
    tab = os.environ.get("WIN_TAB", "").strip()
    if tab and "tab" not in cmd:
        cmd["tab"] = tab
    # 🔵 --no-autologin (parsed in wb) turns off the automatic login auto-fill for this command.
    if os.environ.get("WIN_NO_AUTOLOGIN", "").strip():
        cmd["noAutologin"] = True
    # 🔵 --scope (parsed in wb, comma-joined) limits auto-fill to these origins. Split back into
    #    a list; blanks dropped. Empty → key omitted, which the engine reads as unrestricted.
    scope = os.environ.get("WIN_SCOPE", "").strip()
    if scope:
        origins = [s.strip() for s in scope.split(",") if s.strip()]
        if origins:
            cmd["scope"] = origins
    # 🔵 --idem (parsed in wb): one key, one run — the engine replays, never repeats.
    idem_key = os.environ.get("WIN_IDEM", "").strip()
    if idem_key:
        cmd["idem"] = idem_key
    # 🔵 --close (parsed in wb): close this agent's tab when the command is done.
    if os.environ.get("WIN_CLOSE", "").strip():
        cmd["close"] = True
    for env, key in (("WIN_KEEP", "keep"), ("WIN_ASKED", "asked")):
        if os.environ.get(env, "").strip():
            cmd[key] = os.environ[env].strip()
    print(json.dumps(cmd, ensure_ascii=False))
