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

# A profile folder with glob metacharacters in its name (the Firefox profile
# manager uses the name the user typed): yt-dlp globs the path, so main sends
# it escaped (globEscapePath in browser-profiles.ts: '[' '*' '?' -> '[x]').
# The unescaped path finds nothing; the escaped one finds exactly that DB.
def glob_escape_like_main(path: str) -> str:
    return "".join(f"[{c}]" if c in "[*?" else c for c in path)


with tempfile.TemporaryDirectory() as tmp:
    odd = "eeee.Work [old]" if os.name == "nt" else "eeee.Work [old] *?"
    d = os.path.join(tmp, "Profiles", odd)
    os.makedirs(d)
    open(os.path.join(d, "cookies.sqlite"), "wb").close()
    # A decoy whose name the unescaped bracket expression would match.
    decoy = os.path.join(tmp, "Profiles", "eeee.Work o")
    os.makedirs(decoy)
    open(os.path.join(decoy, "cookies.sqlite"), "wb").close()

    def dbs_for(spec_path):
        tup = daemon.parse_browser_spec(f"firefox:{spec_path}")
        assert tup[1] == spec_path, tup
        return [os.path.normcase(os.path.abspath(f)) for f in yc._firefox_cookie_dbs([tup[1]])]

    want = [os.path.normcase(os.path.join(d, "cookies.sqlite"))]
    assert dbs_for(d) != want, "unescaped path unexpectedly matched literally"
    assert dbs_for(glob_escape_like_main(d)) == want, dbs_for(glob_escape_like_main(d))

# Invalid specs fail cleanly.
for bad in ("", ":Profile 1", "+KEYRING"):
    try:
        daemon.parse_browser_spec(bad)
        raise AssertionError(f"accepted {bad!r}")
    except ValueError:
        pass

# Home directory is scrubbed from text bound for the log.
home = os.path.expanduser("~")
user = os.path.basename(home.rstrip("\\/"))
assert home not in daemon.scrub(f"could not find firefox cookies database in '{home}{sep}x'")
# yt-dlp's own message: ', '.join(map(repr, search_roots)) -> doubled
# backslashes on Windows.
p = os.path.join(home, "AppData", "Roaming", "Mozilla", "Firefox", "Profiles", "abcd.default")
msg = f"could not find firefox cookies database in {p!r}"
out = daemon.scrub(msg)
assert user not in out, out
assert out.startswith("could not find firefox cookies database in '~"), out
# Forward-slash and quoted forms.
for form in (home.replace("\\", "/"), '"' + home + '"', repr(home)):
    assert user not in daemon.scrub(f"x {form} y"), form
# Synthetic Windows home, independent of the machine running the test.
pat = daemon._home_pattern("C:\\Users\\Someone")
assert pat.sub("~", repr("C:\\Users\\Someone\\AppData\\x")) == "'~\\\\AppData\\\\x'"
assert pat.sub("~", "C:/Users/Someone/x") == "~/x"
assert daemon._home_pattern("") is None
assert daemon.scrub("no paths here") == "no paths here"

print("ok")
