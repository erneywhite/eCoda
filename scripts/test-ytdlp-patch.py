# Checks resources/yt-dlp-patch.py against the REAL yt_dlp source from the
# bundled zipapp (no network: page downloads are intercepted). If a yt-dlp
# update renames the hooked internals, this test fails loudly.
# Run: python scripts/test-ytdlp-patch.py [path-to-yt-dlp-zipapp]
import importlib.util
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
resources = os.path.join(here, "..", "resources")
zipapp = sys.argv[1] if len(sys.argv) > 1 else os.path.join(resources, "yt-dlp")
if not os.path.exists(zipapp):
    sys.stderr.write(f"yt-dlp zipapp not found at {zipapp} (run scripts/fetch-ytdlp.mjs)\n")
    sys.exit(1)
sys.path.insert(0, zipapp)

import yt_dlp  # noqa: E402

spec = importlib.util.spec_from_file_location("ecoda_ytdlp_patch", os.path.join(resources, "yt-dlp-patch.py"))
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)

state = {"index": 0}
assert patch.apply(lambda: state["index"]) is True
# Idempotent.
assert patch.apply(lambda: state["index"]) is True

VID = "aaaaaaaaaaa"
FAKE_PAGE = 'ytcfg.set({"SESSION_INDEX": 0, "LOGGED_IN": true});'
calls = []

ydl = yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True})
ie = ydl.get_info_extractor("Youtube")
# The real class, not the lazy stub used only for URL matching.
assert type(ie).__name__ == "YoutubeIE", type(ie)


def fake_download_webpage(url_or_request, video_id, *args, **kwargs):
    calls.append((url_or_request, kwargs.get("query")))
    return FAKE_PAGE


ie._download_webpage = fake_download_webpage


def run_all():
    calls.clear()
    ie._download_initial_webpage(f"https://music.youtube.com/watch?v={VID}", "web_music", VID)
    ytcfg = ie._download_ytcfg("web_music", VID)
    session = ie._extract_session_index(ytcfg)
    headers = ie.generate_api_headers(ytcfg=ytcfg, default_client="web_music")
    return list(calls), session, headers


# Index 0 is applied too: the page's ytcfg must not decide the account (it
# belongs to whichever account the browser used last; here it says 3, with
# that account's brand channel as the delegated session).
FAKE_PAGE = 'ytcfg.set({"SESSION_INDEX": 3, "LOGGED_IN": true, "DATASYNC_ID": "999||888"});'
state["index"] = 0
c, session, headers = run_all()
assert c[0][0] == f"https://music.youtube.com/watch?v={VID}", c
assert c[0][1].get("authuser") == "0", c
assert c[1] == ("https://music.youtube.com", {"authuser": "0"}), c
assert session == 0, session
assert str(headers.get("X-Goog-AuthUser")) == "0", headers
# No X-Goog-PageId: audio never comes from the page's brand channel.
assert "X-Goog-PageId" not in headers, headers
FAKE_PAGE = 'ytcfg.set({"SESSION_INDEX": 0, "LOGGED_IN": true});'

# Index 2: watch page and client-config page carry authuser=2, session
# index and X-Goog-AuthUser follow it even though the page's ytcfg says 0.
state["index"] = 2
c, session, headers = run_all()
assert c[0][1].get("authuser") == "2" and c[0][1].get("bpctr") == "9999999999", c
assert c[1] == ("https://music.youtube.com", {"authuser": "2"}), c
assert session == 2, session
assert str(headers.get("X-Goog-AuthUser")) == "2", headers

# An explicit authuser already in the URL is left alone; non-YouTube hosts
# and the public iframe API get nothing.
calls.clear()
ie._download_webpage_with_retries("https://music.youtube.com/?authuser=5", VID)
ie._download_webpage_with_retries("https://www.youtube.com/iframe_api", VID)
ie._download_webpage_with_retries("https://example.com/page", VID)
assert calls == [
    ("https://music.youtube.com/?authuser=5", None),
    ("https://www.youtube.com/iframe_api", None),
    ("https://example.com/page", None),
], calls

# A broken index getter falls through to yt-dlp's own choice, never a crash
# (and the delegated session from the page is used again).
state["index"] = "junk"
FAKE_PAGE = 'ytcfg.set({"SESSION_INDEX": 0, "LOGGED_IN": true, "DATASYNC_ID": "999||888"});'
c, session, headers = run_all()
assert c[1] == ("https://music.youtube.com", None), c
assert "authuser" not in (c[0][1] or {}), c
assert headers.get("X-Goog-PageId") == "999", headers
FAKE_PAGE = 'ytcfg.set({"SESSION_INDEX": 0, "LOGGED_IN": true});'

# The per-call launcher applies the patch quietly and runs yt-dlp's CLI.
import subprocess  # noqa: E402

run = subprocess.run(
    [sys.executable, os.path.join(resources, "yt-dlp-run.py"), zipapp, "--version"],
    capture_output=True,
    text=True,
    timeout=120,
    env={**os.environ, "ECODA_AUTHUSER": "2"},
)
assert run.returncode == 0, run
assert run.stdout.strip() == yt_dlp.version.__version__, run.stdout
assert "yt-dlp-patch" not in run.stderr, run.stderr

print(f"ok (yt-dlp {yt_dlp.version.__version__})")
