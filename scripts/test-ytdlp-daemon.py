# Wire-level test of resources/yt-dlp-daemon.py against a stub yt_dlp: runs
# the real daemon and talks to it over stdin/stdout. Covers the recovery from
# stale browser cookies and the account index (authuser) plumbing.
# Run: python scripts/test-ytdlp-daemon.py
import json
import os
import subprocess
import sys
import tempfile

# Single-module stub: no youtube extractor inside, so the account patch
# can't be applied (patch_ok false) and the daemon must still work.
STUB = """
import os
BUILDS = os.environ["STUB_BUILDS"]

class YoutubeDL:
    def __init__(self, opts):
        with open(BUILDS, "a") as f:
            f.write("x")
        self.n = len(open(BUILDS).read())
        self.calls = 0

    def extract_info(self, url, download=False):
        self.calls += 1
        vid = url.split("v=")[1]
        if vid == "unavailable":
            raise Exception("Video unavailable")
        # The first instance's cookies go stale after its second call.
        if self.n == 1 and self.calls > 2:
            raise Exception("Requested format is not available")
        return {"title": vid, "ext": "webm", "url": f"http://stream/{self.n}/{vid}"}
"""

# Package stub with the two YouTube extractor hooks the account patch wraps.
# extract_info reports the session index and the webpage query the patched
# extractor would use, plus which YoutubeDL instance answered.
PKG_INIT = """
import os
BUILDS = os.environ["STUB_BUILDS"]

class YoutubeDL:
    def __init__(self, opts):
        with open(BUILDS, "a") as f:
            f.write("x")
        self.n = len(open(BUILDS).read())

    def extract_info(self, url, download=False):
        from yt_dlp.extractor.youtube._base import YoutubeBaseInfoExtractor as B
        ie = B()
        page = ie._download_webpage_with_retries(url, "vid", query={"bpctr": "1"})
        cfg = ie._download_webpage_with_retries("https://music.youtube.com", "vid")
        js = ie._download_webpage_with_retries("https://www.youtube.com/iframe_api", "vid")
        title = json.dumps({
            "session": B._extract_session_index({"SESSION_INDEX": 0}),
            "page": page, "cfg": cfg, "js": js, "n": self.n,
        })
        return {"title": title, "ext": "webm", "url": "http://stream/x"}

import json
"""
PKG_BASE = """
class YoutubeBaseInfoExtractor:
    @staticmethod
    def _extract_session_index(*data):
        for ytcfg in data:
            if ytcfg.get("SESSION_INDEX") is not None:
                return ytcfg["SESSION_INDEX"]

    def _download_webpage_with_retries(self, *args, **kwargs):
        return kwargs.get("query")
"""

here = os.path.dirname(os.path.abspath(__file__))
daemon = os.path.join(here, "..", "resources", "yt-dlp-daemon.py")


def start(zipapp, builds):
    return subprocess.Popen(
        [sys.executable, daemon, zipapp],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        env={**os.environ, "STUB_BUILDS": builds},
    )


def make_ask(proc):
    def ask(vid, **extra):
        proc.stdin.write(json.dumps({"id": 1, "cmd": "resolve", "videoId": vid, "browser": "firefox", **extra}) + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    return ask


# 1. Stale cookies recovery (single-module stub, patch not applicable).
with tempfile.TemporaryDirectory() as tmp:
    with open(os.path.join(tmp, "yt_dlp.py"), "w") as f:
        f.write(STUB)
    builds = os.path.join(tmp, "builds")
    proc = start(tmp, builds)
    ask = make_ask(proc)

    def build_count():
        return len(open(builds).read())

    hello = json.loads(proc.stdout.readline())
    assert hello == {"id": 0, "hello": True, "patch_ok": False}, hello

    # A freshly built instance failed: no pointless rebuild.
    r = ask("unavailable")
    assert not r["ok"] and build_count() == 1, r

    # Cached instance still good.
    r = ask("a")
    assert r["ok"] and r["url"] == "http://stream/1/a", r
    assert build_count() == 1

    # Cookies went stale: the cached instance fails, a rebuilt one answers.
    r = ask("b")
    assert r["ok"] and r["url"] == "http://stream/2/b", r
    assert build_count() == 2

    # The rebuilt instance stays cached.
    r = ask("c")
    assert r["ok"] and r["url"] == "http://stream/2/c", r
    assert build_count() == 2

    # A cached instance and a truly unavailable track: one retry, then the
    # error reaches the caller instead of looping.
    r = ask("unavailable")
    assert not r["ok"] and "unavailable" in r["error"], r
    assert build_count() == 3

    # An authuser on a daemon without the patch is accepted (and ignored by
    # the stub); ping reports the patch state.
    r = ask("d", authuser=2)
    assert r["ok"], r
    proc.stdin.write(json.dumps({"id": 7, "cmd": "ping"}) + "\n")
    proc.stdin.flush()
    assert json.loads(proc.stdout.readline()) == {"id": 7, "ok": True, "patch_ok": False}

    proc.stdin.close()
    proc.wait(timeout=10)

# 2. authuser plumbing through the real patch file (package stub).
with tempfile.TemporaryDirectory() as tmp:
    pkg = os.path.join(tmp, "yt_dlp")
    os.makedirs(os.path.join(pkg, "extractor", "youtube"))
    with open(os.path.join(pkg, "__init__.py"), "w") as f:
        f.write(PKG_INIT)
    for sub in ("extractor", os.path.join("extractor", "youtube")):
        open(os.path.join(pkg, sub, "__init__.py"), "w").close()
    with open(os.path.join(pkg, "extractor", "youtube", "_base.py"), "w") as f:
        f.write(PKG_BASE)
    builds = os.path.join(tmp, "builds")
    proc = start(tmp, builds)
    ask = make_ask(proc)

    hello = json.loads(proc.stdout.readline())
    assert hello == {"id": 0, "hello": True, "patch_ok": True}, hello

    def info(**extra):
        r = ask("vid0000000a", **extra)
        assert r["ok"], r
        return json.loads(r["title"])

    # No authuser / 0: original behaviour, no query added.
    t = info()
    assert t["session"] == 0 and t["page"] == {"bpctr": "1"} and t["cfg"] is None, t
    first = t["n"]
    t = info(authuser=0)
    assert t["session"] == 0 and t["cfg"] is None and t["n"] == first, t

    # Index 2: forced session index, authuser on YouTube pages, not on the
    # public iframe API; a separate YoutubeDL instance.
    t = info(authuser=2)
    assert t["session"] == 2, t
    assert t["page"] == {"bpctr": "1", "authuser": "2"}, t
    assert t["cfg"] == {"authuser": "2"}, t
    assert t["js"] is None, t
    assert t["n"] != first, t
    second = t["n"]
    t = info(authuser=2)
    assert t["n"] == second, t

    # Back to 0: hooks fall through again; the index-2 instance was dropped
    # when the index-0 one was rebuilt.
    t = info()
    assert t["session"] == 0 and t["cfg"] is None and t["n"] not in (first, second), t

    # Junk authuser values are treated as 0.
    for junk in ("1", True, -1, 500, None):
        t = info(authuser=junk)
        assert t["session"] == 0 and t["cfg"] is None, (junk, t)

    proc.stdin.close()
    proc.wait(timeout=10)

print("ok")
