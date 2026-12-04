# Helper for scripts/test-browser-profiles.mjs: for each --cookies-from-browser
# spec (JSON list in argv[2]) runs the daemon's spec parser and then yt-dlp's
# own cookie database lookup from the bundled zipapp (argv[1]), and prints
# the databases it would read as a JSON list of lists.
# Run by the test only: python -I spec-probe.py <zipapp> '<json specs>'
import importlib.util
import json
import os
import sys

sys.dont_write_bytecode = True

here = os.path.dirname(os.path.abspath(__file__))
resources = os.path.join(here, "..", "..", "resources")
zipapp = sys.argv[1]
specs = json.loads(sys.argv[2])

sys.stdout.reconfigure(encoding="utf-8")
# Load the daemon as a module: it imports yt_dlp from argv[1] and stops short
# of main() because __name__ is not "__main__".
sys.argv = [os.path.join(resources, "yt-dlp-daemon.py"), zipapp]
spec = importlib.util.spec_from_file_location("ecoda_daemon", sys.argv[0])
daemon = importlib.util.module_from_spec(spec)
spec.loader.exec_module(daemon)

from yt_dlp import cookies as yc  # noqa: E402

out = []
for s in specs:
    browser, profile, _keyring, _container = daemon.parse_browser_spec(s)
    if browser == "firefox":
        # The same root list _extract_firefox_cookies builds for a path.
        assert yc._is_path(profile), s
        out.append(list(yc._firefox_cookie_dbs([profile])))
    else:
        # _extract_chrome_cookies: a path profile is the search root.
        assert yc._is_path(profile), s
        out.append(list(yc._find_files(profile, "Cookies", None)))
sys.stdout.write(json.dumps(out, ensure_ascii=False))
