# Persistent yt-dlp worker. Spawned once at app startup; eCoda sends
# newline-delimited JSON requests over stdin and reads newline-delimited
# JSON responses from stdout. Cuts per-resolve Python + extractor init
# (~1.5-2s) out of the hot path — only network time remains.
#
# Protocol:
#   stdout ← {"id": 0, "hello": true, "patch_ok": <bool>}   (first line, once)
#   stdin  → {"id": <int>, "cmd": "resolve", "videoId": "...", "browser": "...", "denoPath": "...",
#             "authuser": <int, optional, default 0>}
#             "browser" is a --cookies-from-browser value (BROWSER[+KEYRING][:PROFILE][::CONTAINER]),
#             parsed into the cookiesfrombrowser tuple the way the yt-dlp CLI does it
#   stdout ← {"id": <int>, "ok": true, "title": "...", "ext": "...", "url": "..."}
#          | {"id": <int>, "ok": false, "error": "..."}
#   stdin  → {"id": <int>, "cmd": "ping"}        → {"id": ..., "ok": true, "patch_ok": <bool>}
#   stdin  → {"id": <int>, "cmd": "exit"}        → process exits 0
#
# Argv: sys.argv[1] = absolute path to the yt-dlp zipapp (so we can
#       import yt_dlp from it via zipimport).
#
# Anything yt-dlp prints to its own stdout (no-op normally with
# quiet=True) is captured and dropped; warnings go to stderr where Node
# forwards them to the main log (see _QuietLogger).

import sys
import os
import io
import re
import json
import contextlib
import importlib.util
import traceback

if len(sys.argv) < 2:
    sys.stderr.write("usage: yt-dlp-daemon.py <yt-dlp-zipapp-path>\n")
    sys.exit(2)

ZIPAPP_PATH = sys.argv[1]
sys.path.insert(0, ZIPAPP_PATH)

import yt_dlp  # noqa: E402

# Google account index for the request being processed (X-Goog-AuthUser).
# Requests are handled one at a time, so a module global is enough; the
# patch reads it on every webpage / InnerTube call.
_current_authuser = 0


def _home_pattern(home: str):
    """Regex for the home directory in any form yt-dlp prints it: separators
    match one or more slashes or backslashes, because its "could not find
    firefox cookies database in ..." message uses repr() of the path, which
    doubles every Windows backslash."""
    parts = [p for p in re.split(r"[\\/]+", home or "") if p]
    if not parts or len("".join(parts)) < 3:
        return None
    lead = r"[\\/]+" if re.match(r"[\\/]", home) else ""
    flags = re.IGNORECASE if os.name == "nt" or sys.platform == "darwin" else 0
    return re.compile(lead + r"[\\/]+".join(re.escape(p) for p in parts), flags)


_HOME_RE = _home_pattern(os.path.expanduser("~"))


def scrub(text) -> str:
    """Replaces the home directory (it carries the OS user name) with ~ in
    text that goes to main.log or the renderer: yt-dlp names the profile
    path in its cookie errors."""
    text = str(text)
    if _HOME_RE is not None:
        text = _HOME_RE.sub("~", text)
    return text


def _load_patch_and_apply() -> bool:
    """Installs yt-dlp-patch.py (next to this file). False when the hooks
    could not be installed: resolves then use the browser's default account
    whatever index is asked for."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "yt-dlp-patch.py")
    try:
        spec = importlib.util.spec_from_file_location("ecoda_ytdlp_patch", path)
        if spec is None or spec.loader is None:
            raise ImportError(f"cannot load {path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return bool(mod.apply(lambda: _current_authuser))
    except Exception as err:  # noqa: BLE001
        # Scrubbed: a missing file or an ImportError names a full path.
        sys.stderr.write(f"[yt-dlp-daemon] account patch not applied: {scrub(err)}\n")
        return False


PATCH_OK = _load_patch_and_apply()


class _QuietLogger:
    """yt-dlp logger that drops debug/info. Warnings and errors go to
    stderr, which Node forwards to main.log: they are the only trace of WHY
    a resolve failed ("cookies are no longer valid", "n challenge solving
    failed"). Each warning text is logged once per process, because some
    repeat on every request."""

    def __init__(self):
        self._seen = set()

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        if msg not in self._seen:
            self._seen.add(msg)
            sys.stderr.write(f"[yt-dlp] {scrub(msg)}\n")

    def error(self, msg):
        sys.stderr.write(f"[yt-dlp] {scrub(msg)}\n")


_BASE_OPTS = {
    "format": "bestaudio",
    "noplaylist": True,
    "quiet": True,
    "no_warnings": True,
    "logger": _QuietLogger(),
    # YT Music client first, mobile web as fallback — matches resolveAudio
    # in ytdlp.ts. Some Premium / region-fenced tracks come back "Video
    # unavailable" under the default web client but resolve cleanly via
    # web_music. At times YouTube stops treating the session as Premium for
    # web_music / web / tv and demands a PO token, so every format is
    # skipped ("Requested format is not available"); mweb kept returning the
    # full-quality formats with the same cookies during those windows.
    "extractor_args": {"youtube": {"player_client": ["web_music", "mweb"]}},
}

# YoutubeDL instances are expensive to construct (loading 1864 extractors,
# spinning up the requests session, parsing cookies). Cache one per
# (browser spec, denoPath, authuser) combination so subsequent resolves reuse it.
# The account index is part of the key so nothing an extractor keeps between
# calls (ytcfg, session data) can carry over from one account to another;
# instances for other indices are dropped when a new one is built, since the
# app uses one account at a time.
#
# The instance reads the browser's cookies once, at construction, and eCoda
# can run for days. The browser rotates its YouTube session meanwhile, the
# copy here goes stale, and from then on EVERY resolve fails with "Requested
# format is not available" (logged out, no format passes). So _resolve drops
# a reused instance on failure and retries once on a fresh one.
_ydl_cache: dict = {}


def _parse_authuser(raw) -> int:
    # bool is an int subclass: reject it explicitly.
    if isinstance(raw, bool) or not isinstance(raw, int):
        return 0
    return raw if 0 < raw < 100 else 0


# Same grammar as yt-dlp's --cookies-from-browser option,
# BROWSER[+KEYRING][:PROFILE][::CONTAINER] (yt_dlp/__init__.py, 2026.11.23).
_BROWSER_SPEC = re.compile(r'''(?x)
    (?P<name>[^+:]+)
    (?:\s*\+\s*(?P<keyring>[^:]+))?
    (?:\s*:\s*(?!:)(?P<profile>.+?))?
    (?:\s*::\s*(?P<container>.+))?
''')


def parse_browser_spec(spec: str) -> tuple:
    """The cookiesfrombrowser tuple (BROWSER, PROFILE, KEYRING, CONTAINER)
    the CLI builds from a --cookies-from-browser value. eCoda sends the same
    string to both, e.g. "firefox:<profile dir>" or "chrome:<profile path>";
    passed whole as BROWSER, yt-dlp rejected it as an unknown browser.
    yt-dlp itself checks the name and keyring when it loads the cookies."""
    m = _BROWSER_SPEC.fullmatch(spec)
    if m is None:
        raise ValueError("invalid cookies from browser arguments")
    name, keyring, profile, container = m.group("name", "keyring", "profile", "container")
    return (name.strip().lower(), profile, keyring.upper() if keyring is not None else None, container)


def _get_ydl(browser: str | None, deno_path: str | None, authuser: int = 0) -> yt_dlp.YoutubeDL:
    # The browser spec (and with it the profile) is part of the key: another
    # profile means other cookies. Instances for another spec or index are
    # dropped when a new one is built, since the app uses one at a time.
    key = (browser, deno_path, authuser)
    if key in _ydl_cache:
        return _ydl_cache[key]
    for other in [k for k in _ydl_cache if k[0] != browser or k[2] != authuser]:
        _ydl_cache.pop(other, None)
    opts = dict(_BASE_OPTS)
    if browser:
        opts["cookiesfrombrowser"] = parse_browser_spec(browser)
    if deno_path:
        # Same shape the CLI builds from `--js-runtimes deno:<path>` —
        # see yt_dlp/__init__.py "js_runtimes = {...}" parsing.
        opts["js_runtimes"] = {"deno": {"path": deno_path}}
    ydl = yt_dlp.YoutubeDL(opts)
    _ydl_cache[key] = ydl
    return ydl


def _extract(ydl: yt_dlp.YoutubeDL, url: str) -> dict:
    # extract_info with download=False returns the info dict for the
    # selected format (because we set format='bestaudio'). info['url']
    # is the playable stream URL with n-sig solved.
    sink = io.StringIO()
    with contextlib.redirect_stdout(sink):
        info = ydl.extract_info(url, download=False)
    if not info:
        raise RuntimeError("yt-dlp returned no info")
    stream_url = info.get("url")
    if not stream_url:
        # Selected format didn't carry a direct URL (rare — usually means
        # YT forced SABR streaming and yt-dlp could not solve it).
        raise RuntimeError("no stream URL in selected format")
    return {
        "title": info.get("title") or "",
        "ext": info.get("ext") or "",
        "url": stream_url,
    }


def _resolve(payload: dict) -> dict:
    global _current_authuser
    video_id = payload["videoId"]
    browser = payload.get("browser")
    deno_path = payload.get("denoPath")
    authuser = _parse_authuser(payload.get("authuser"))
    _current_authuser = authuser
    url = f"https://music.youtube.com/watch?v={video_id}"
    key = (browser, deno_path, authuser)
    reused = key in _ydl_cache
    try:
        return _extract(_get_ydl(browser, deno_path, authuser), url)
    except Exception as err:  # noqa: BLE001
        # A freshly built instance already has current cookies, so retrying
        # would only repeat the same failure. The cost for a track that is
        # really unavailable is one rebuild (~3s) per click.
        if not reused:
            raise
        sys.stderr.write(f"[yt-dlp-daemon] {video_id} failed, re-reading cookies and retrying: {scrub(err)}\n")
        _ydl_cache.pop(key, None)
        return _extract(_get_ydl(browser, deno_path, authuser), url)


def _write(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True))
    sys.stdout.write("\n")
    sys.stdout.flush()


def main() -> int:
    # Banner: tells the app right away whether audio can follow the chosen
    # account (see yt-dlp-patch.py).
    _write({"id": 0, "hello": True, "patch_ok": PATCH_OK})
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        req_id = None
        try:
            req = json.loads(raw)
            req_id = req.get("id")
            cmd = req.get("cmd")
            if cmd == "resolve":
                result = _resolve(req)
                _write({"id": req_id, "ok": True, **result})
            elif cmd == "ping":
                _write({"id": req_id, "ok": True, "patch_ok": PATCH_OK})
            elif cmd == "exit":
                _write({"id": req_id, "ok": True})
                return 0
            else:
                _write({"id": req_id, "ok": False, "error": f"unknown cmd {cmd}"})
        except Exception as err:  # noqa: BLE001
            sys.stderr.write(f"[yt-dlp-daemon] error: {scrub(traceback.format_exc())}")
            _write({"id": req_id, "ok": False, "error": scrub(err)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
