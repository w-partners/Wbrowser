#!/usr/bin/env python3
"""Prints wb's JSON responses in a human-readable form.

Left as an inline `python3 -c`, it breaks once shell quoting and f-string escaping
get mixed together (it actually broke — 2026-08-23). Keeping it as a file removes that layer.
"""
import json, os
import sys


def sel_of(x):
    """Builds a selector pointing at an input field. Most specific first: id > name > tag."""
    if x.get("id"):
        return "#" + x["id"]
    if x.get("name"):
        return "[name=%s]" % x["name"]
    return x.get("tag") or "?"


def video(v):
    """What is in a video or a recording: words, sounds, frames. Used by `wb video` and by a read."""
    bits = []
    if v.get("title"):
        bits.append(v["title"][:70])
    if v.get("uploader"):
        bits.append("by " + v["uploader"])
    if v.get("seconds"):
        bits.append("%ss" % round(v["seconds"], 1))
    if v.get("width"):
        bits.append("%sx%s" % (v["width"], v["height"]))
    icon = "🎧 " if v.get("audioOnly") else "🎬 "
    print(icon + ("  ·  ".join(bits) or ("audio" if v.get("audioOnly") else "video")))
    if v.get("note"):
        print("🔵 " + v["note"])
    t = v.get("transcript")
    if t is not None:
        segs = t.get("segments") or []
        print()
        if segs:
            print("🎙️ transcript (%s, %s):" % (t.get("language") or "?",
                  "the site's captions" if t.get("source") == "captions" else "local — no API"))
            for sg in segs[:40]:
                print("   [%5.1f] %s" % (sg.get("start") or 0, sg.get("text") or ""))
            more = (t.get("total") or len(segs)) - 40
            if more > 0:
                print("   … %d more lines: %s" % (more, v.get("transcriptFile") or "in the JSON"))
        else:
            print("🎙️ " + (t.get("note") or "no speech"))
    elif v.get("transcriptError"):
        print()
        print("🔵 " + v["transcriptError"])
    s = v.get("sounds")
    if s:
        names = ", ".join("%s %d%%" % (x["label"], round(x["p"] * 100)) for x in s.get("labels") or [])
        print("🔊 sounds%s: %s" % (" (heard %ds: start, middle, end)" % s["heardSeconds"] if s.get("heardSeconds") else "",
                                  names or "nothing recognisable"))
        if s.get("loudnessLufs") is not None:
            print("   loudness %s LUFS, peak %s dB" % (s["loudnessLufs"], s.get("peakDb")))
    elif v.get("soundsError"):
        print("🔵 " + v["soundsError"])
    frames = v.get("frames") or []
    if frames:
        print()
        print("%d frames — Read these to see inside the video:" % len(frames))
        for f in frames:
            print("  " + f)
    elif v.get("video"):
        print("  file: " + v["video"])


def media(m):
    """The automatic analysis of what plays on the page that was just read."""
    # The address, not "this page": a player moves on to the next clip by itself.
    how = "wb video '%s'" % (m.get("url") or "").replace("'", "%27")
    if m.get("video"):
        print()
        video(m["video"])
    elif m.get("state") == "running":
        print("  🎬 this page has video or audio — it is being watched and listened to now. "
              "You have not read this page until you have the result; this waits for it:\n     " + how)
    elif m.get("state") == "done":
        print("  🎬 already analysed — again: " + how)
    elif m.get("state") == "skipped":
        print("  🎬 not analysed on its own: %s. To do it anyway: %s" % (m.get("why"), how))
    elif m.get("state") == "off":
        print("  🎬 this page has video or audio, but %s" % m.get("why"))
    else:
        print("  🔴 the video/audio on this page could not be analysed: %s" % (m.get("error") or "?")[:300])


def main():
    raw = sys.stdin.read()
    try:
        d = json.loads(raw)
    except Exception:
        # If it can't be parsed, show the raw text as-is. We do not swallow it silently.
        print(raw.strip() or "(empty response — is the engine up? ./wb status)")
        return 1

    if "error" in d:
        print("❌ " + str(d["error"]))
        return 1

    # 🔴 A `go` that did not go must not end as success. Reported 2026-12-03: on a first launch
    #    `wb go` printed only the startup lines, exited 0, and the next `eval` found no page —
    #    a reply with neither `goto` in done nor an error printed nothing at all here.
    #    Say so, show what came back (so the cause can be read off it), and fail.
    if os.environ.get("WB_EXPECT") == "goto" and not any(
            str(x).startswith("goto ") for x in (d.get("done") or [])):
        print("❌ go did not navigate — the engine answered without a goto and without an error. "
              "Nothing was opened; run the same go again. The reply was:")
        print(raw.strip()[:800])
        return 1

    up = d.get("upload") or {}
    for f in up.get("files") or []:
        # An image the engine cleaned, or a file that went in with whatever is in it.
        print("📎 %s (%s, %d bytes)%s" % (f.get("name"), f.get("kind"), f.get("bytes") or 0,
              "  metadata removed" if f.get("cleaned") else "  🟡 put in as it is — metadata not removed"))
    if up.get("stopped"):
        print("🔴 upload: " + up["stopped"])
    if d.get("done"):
        # Which account's window, and whose tab. Both are needed to know what you were
        # looking at: tabs are keyed by (agent, tab), so two callers on the default
        # `main` are on different pages. Without the agent, two answers that read
        # different tabs are indistinguishable — reported 2026-08-31 by someone who
        # compared `curl` against `wb`, saw different pages, and went looking for a
        # parser bug that did not exist.
        acct = d.get("account")
        who = d.get("agent")
        bits = [b for b in (acct, who and "agent %s" % who) if b]
        prefix = "[%s] " % " · ".join(bits) if bits else ""
        print("· " + prefix + ", ".join(d["done"]))

    ms = d.get("sinceInputMs")
    if ms is not None:
        print("  since last input: %.1fs%s" % (ms / 1000.0,
              " — if its effect is not here yet, read again; do not repeat it" if ms < 1000 else ""))

    # eval result
    # 🔴 Print it whole. `eval` returns the one value you asked for by name, which is a
    #    different thing from the page summary below — there we cut lists short because
    #    the point is a glance, here the value *is* the answer.
    #    This used to stop at 1200 characters with nothing to say it had, so a query that
    #    returned more looked like it had returned exactly that much. The data was never
    #    missing: the engine sends the whole result and only this line dropped it.
    if "result" in d:
        v = d["result"]
        print("  result:", v if isinstance(v, str) else json.dumps(v, ensure_ascii=False))
    # 🔴 A part that failed has to say so. These are set when read or shot timed out
    #    but the rest of the command worked — silence here would mean the caller sees
    #    a reply with no page in it and no reason given.
    # 🔴 A command the fallback could not run must be visible HERE, not only in the JSON.
    #    The engine already said so (unsupportedOnFallback) — printing `done` alone would
    #    show "· newtab" for a request that also asked for something that never ran, which
    #    reads as success. Same failure as "0 posts from ?": the value existed and the
    #    screen dropped it (reported 2026-09-28, 20 minutes lost to it).
    if d.get("unsupportedOnFallback"):
        print("  🔴 " + str(d["unsupportedOnFallback"]))
    if d.get("readError"):
        print("  🔴 read:", d["readError"])
    if d.get("shotError"):
        print("  🔴 screenshot:", d["shotError"], "(the rest of the command still ran)")
    if d.get("evalError"):
        print("  ❌ execution error:", d["evalError"])
    if d.get("reconnect"):
        c = d.get("challenge") or {}
        print("  🔴 needs a person (%s): %s — %s" % (c.get("kind", "?"), c.get("reason", ""), (c.get("url") or "")[:80]))
        print("     reconnect: true — nothing more was typed or clicked. Finish it by hand in this tab, then run again.")
    if (d.get("idem") or {}).get("replayed"):
        print("  🔵 idem %s: already ran at %s — this is that run's reply; nothing ran again" % (d["idem"].get("key"), d["idem"].get("at")))
    if (d.get("autologin") or {}).get("error"):
        print("  🔴", d["autologin"]["error"])
    if (d.get("autologin") or {}).get("submitError"):
        print("  🔴 login filled, but", d["autologin"]["submitError"])

    ICON = {"error": "🔴", "warning": "🟡", "warn": "🟡", "info": "🔵", "log": "  ", "debug": "  "}

    con = d.get("console")
    if con is not None:
        print("  console (%d)" % len(con))
        for m in con:
            where = ""
            if m.get("url"):
                where = "  ← %s:%s" % (m["url"].rsplit("/", 1)[-1][:28], m.get("line", ""))
            print("   %s %s%s" % (ICON.get(m.get("type"), "  "),
                                  (m.get("text") or "").replace("\n", " ")[:110], where))
        if not con:
            print("   (none)")

    errs = d.get("errors")
    if errs is not None:
        print("  uncaught exceptions (%d)" % len(errs))
        for e in errs:
            print("   🔴 %s" % (e.get("message") or "")[:110])
            for ln in (e.get("stack") or "").split("\n")[1:3]:
                if ln.strip():
                    print("      %s" % ln.strip()[:100])
        if not errs:
            print("   (none)")

    net = d.get("network")
    if net is not None:
        print("  failed requests (%d)" % len(net))
        for r in net:
            tag = r.get("status") or r.get("failure") or "?"
            print("   🔴 %-22s %s" % (str(tag)[:22], (r.get("url") or "")[:80]))
        if not net:
            print("   (none)")

    if d.get("media"):
        media(d["media"])

    p = d.get("page")
    if not p:
        return 0

    print("  title:", p.get("title"))
    print("  url  :", (p.get("url") or "")[:100])
    if p.get("h1"):
        print("  h1  :", p["h1"])

    links = p.get("links") or []
    if links:
        print("  links(%d):" % len(links))
        for a in links[:8]:
            print("    - %s  →  %s" % (a.get("text", ""), (a.get("href") or "")[:60]))

    buttons = p.get("buttons") or []
    if buttons:
        print("  buttons(%d): %s" % (len(buttons), ", ".join(buttons[:8])))

    inputs = p.get("inputs") or []
    if inputs:
        print("  inputs(%d):" % len(inputs))
        for x in inputs[:8]:
            hint = x.get("placeholder") or x.get("type") or ""
            # 🔴 Show what the field currently holds. The engine reports it; printing only
            #    the selector meant the one question you ask after typing — "did it land?"
            #    — could not be answered from this output, so people evaluated against the
            #    element themselves and picked the wrong one. Measured 2026-08-25.
            val = x.get("value")
            n = x.get("length")
            if x.get("secret"):
                print("    - %s  (%s)  = %s" % (sel_of(x), hint, val or "(empty)"))
            elif val:
                print("    - %s  (%s)  = %r" % (sel_of(x), hint, val))
            elif n == 0:
                print("    - %s  (%s)  = (empty)" % (sel_of(x), hint))
            else:
                print("    - %s  (%s)" % (sel_of(x), hint))

    # 🔴 The body text. The engine has always sent this and nothing printed it, so a
    #    page whose whole point was its prose read as if it had none — worse than a
    #    cut, because a cut at least shows you the first half.
    #    We keep `read` a glance: the first few lines, with the character count beside
    #    them so you can see there is more. `wb eval 'document.body.innerText'`
    #    returns the rest.
    text = (p.get("text") or "").strip()
    if text:
        head = text[:400]
        lines = head.splitlines()[:6]
        shown = len("\n".join(lines))
        # 🔴 The header has to answer "is this all of it?" on its own. `links(50)` never
        #    needs to: a list is always a sample, so nobody wonders. Body text is
        #    sometimes whole and sometimes not, and if both print `text(N chars):` then
        #    the shortened one gives no sign it was shortened — which is the exact
        #    defect this section was added to fix.
        if shown < len(text):
            print("  text(%d of %d chars):" % (shown, len(text)))
        else:
            print("  text(%d chars, all):" % len(text))
        for line in lines:
            print("    %s" % line)
        if shown < len(text):
            print("    … (wb eval 'document.body.innerText' for all of it)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
