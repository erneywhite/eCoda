# Wire-level test of resources/yt-dlp-daemon.py against a stub yt_dlp: runs
# the real daemon and talks to it over stdin/stdout. Covers the recovery from
# stale browser cookies. Run: python scripts/test-ytdlp-daemon.py
import json
import os
import subprocess
import sys
import tempfile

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

daemon = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "resources", "yt-dlp-daemon.py")

with tempfile.TemporaryDirectory() as tmp:
    with open(os.path.join(tmp, "yt_dlp.py"), "w") as f:
        f.write(STUB)
    builds = os.path.join(tmp, "builds")
    proc = subprocess.Popen(
        [sys.executable, daemon, tmp],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        env={**os.environ, "STUB_BUILDS": builds},
    )

    def ask(vid):
        proc.stdin.write(json.dumps({"id": 1, "cmd": "resolve", "videoId": vid, "browser": "firefox"}) + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    def build_count():
        return len(open(builds).read())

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

    proc.stdin.close()
    proc.wait(timeout=10)

print("ok")
