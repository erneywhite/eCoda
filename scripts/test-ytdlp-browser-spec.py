# Checks that the daemon turns a --cookies-from-browser value into the same
# cookiesfrombrowser tuple as the REAL yt-dlp CLI from the bundled zipapp
# (yt_dlp.parse_options), and that yt-dlp's cookie loader then looks in the
# profile eCoda named. Synthetic profile paths only; no network, no browser.
# Run: python scripts/test-ytdlp-browser-spec.py [path-to-yt-dlp-zipapp]
import importlib.util
import os
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
resources = os.path.join(here, "..", "resources")
zipapp = sys.argv[1] if len(sys.argv) > 1 else os.path.join(resources, "yt-dlp")
if not os.path.exists(zipapp):
    sys.stderr.write(f"yt-dlp zipapp not found at {zipapp} (run scripts/fetch-ytdlp.mjs)\n")
    sys.exit(1)

# Load the daemon as a module: it imports yt_dlp from argv[1] and stops short
# of main() because __name__ is not "__main__".
sys.argv = [os.path.join(resources, "yt-dlp-daemon.py"), zipapp]
spec = importlib.util.spec_from_file_location("ecoda_daemon", sys.argv[0])
daemon = importlib.util.module_from_spec(spec)
spec.loader.exec_module(daemon)

import yt_dlp  # noqa: E402  (already on sys.path through the daemon)
from yt_dlp import cookies as yc  # noqa: E402

sep = os.sep
SPECS = [
    "firefox",
    "chrome",
    f"firefox:{sep}{sep.join(['home', 'someone', 'profiles', 'abcd1234.default-release'])}",
    "firefox:C:\\Users\\someone\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\Ge1Q4wMz.Профиль 1",
    "chrome:Profile 1",
    "edge:Default",
    "chrome:C:\\Users\\someone\\AppData\\Local\\Google\\Chrome\\User Data\\Profile 2",
    "chrome+basictext:Profile 3",
    "firefox:abcd.default::none",
    "firefox::Personal",
    "Brave",
]

for s in SPECS:
    cli = yt_dlp.parse_options(["--cookies-from-browser", s]).ydl_opts["cookiesfrombrowser"]
    ours = daemon.parse_browser_spec(s)
    assert ours == cli, (s, ours, cli)

# Before the fix the daemon passed the whole string as BROWSER: yt-dlp's own
# check rejects that, so a profile never reached it.
try:
    yc._parse_browser_specification("firefox:" + os.path.join("x", "y"))
    raise AssertionError("whole spec accepted as a browser name")
except ValueError:
    pass

# yt-dlp reads the named Firefox profile, not the most recent one.
with tempfile.TemporaryDirectory() as tmp:
    dirs = {}
    for name in ("aaaa.first", "bbbb.second"):
        d = os.path.join(tmp, "Profiles", name)
        os.makedirs(d)
        open(os.path.join(d, "cookies.sqlite"), "wb").close()
        dirs[name] = d
    # "second" is newer: the default pick would take it.
    os.utime(os.path.join(dirs["aaaa.first"], "cookies.sqlite"), (1_000_000, 1_000_000))
    seen = []
    real_newest = yc._newest

    def spy(files):
        files = list(files)
        seen.append(files)
        return real_newest(files)

    yc._newest = spy
    try:
        tup = daemon.parse_browser_spec(f"firefox:{dirs['aaaa.first']}")
        try:
            yc.extract_cookies_from_browser(tup[0], tup[1], keyring=tup[2], container=tup[3])
        except Exception:  # noqa: BLE001  (empty file is not a database)
            pass
    finally:
        yc._newest = real_newest
    assert seen, "cookie lookup did not run"
    found = [os.path.normcase(os.path.abspath(f)) for f in seen[0]]
    assert found == [os.path.normcase(os.path.join(dirs["aaaa.first"], "cookies.sqlite"))], found

# Invalid specs fail cleanly.
for bad in ("", ":Profile 1", "+KEYRING"):
    try:
        daemon.parse_browser_spec(bad)
        raise AssertionError(f"accepted {bad!r}")
    except ValueError:
        pass

# Home directory is scrubbed from text bound for the log.
home = os.path.expanduser("~")
assert home not in daemon.scrub(f"could not find firefox cookies database in '{home}{sep}x'")
assert daemon.scrub("no paths here") == "no paths here"

print("ok")
