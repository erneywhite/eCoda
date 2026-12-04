# Persistent yt-dlp worker. Spawned once at app startup; eCoda sends
# newline-delimited JSON requests over stdin and reads newline-delimited
# JSON responses from stdout. Cuts per-resolve Python + extractor init
# (~1.5-2s) out of the hot path — only network time remains.
#
# Protocol:
#   stdin  → {"id": <int>, "cmd": "resolve", "videoId": "...", "browser": "...", "denoPath": "..."}
#   stdout ← {"id": <int>, "ok": true, "title": "...", "ext": "...", "url": "..."}
#          | {"id": <int>, "ok": false, "error": "..."}
#   stdin  → {"id": <int>, "cmd": "ping"}        → {"id": ..., "ok": true}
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
import json
import contextlib
import traceback

if len(sys.argv) < 2:
    sys.stderr.write("usage: yt-dlp-daemon.py <yt-dlp-zipapp-path>\n")
    sys.exit(2)

ZIPAPP_PATH = sys.argv[1]
sys.path.insert(0, ZIPAPP_PATH)

import yt_dlp  # noqa: E402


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
            sys.stderr.write(f"[yt-dlp] {msg}\n")

    def error(self, msg):
        sys.stderr.write(f"[yt-dlp] {msg}\n")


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
# (browser, denoPath) combination so subsequent resolves reuse it.
#
# The instance reads the browser's cookies once, at construction, and eCoda
# can run for days. The browser rotates its YouTube session meanwhile, the
# copy here goes stale, and from then on EVERY resolve fails with "Requested
# format is not available" (logged out, no format passes). So _resolve drops
# a reused instance on failure and retries once on a fresh one.
_ydl_cache: dict = {}


def _get_ydl(browser: str | None, deno_path: str | None) -> yt_dlp.YoutubeDL:
    key = (browser, deno_path)
    if key in _ydl_cache:
        return _ydl_cache[key]
    opts = dict(_BASE_OPTS)
    if browser:
        # cookiesfrombrowser is a tuple: (BROWSER, PROFILE, KEYRING, CONTAINER)
        opts["cookiesfrombrowser"] = (browser,)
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
    video_id = payload["videoId"]
    browser = payload.get("browser")
    deno_path = payload.get("denoPath")
    url = f"https://music.youtube.com/watch?v={video_id}"
    key = (browser, deno_path)
    reused = key in _ydl_cache
    try:
        return _extract(_get_ydl(browser, deno_path), url)
    except Exception as err:  # noqa: BLE001
        # A freshly built instance already has current cookies, so retrying
        # would only repeat the same failure. The cost for a track that is
        # really unavailable is one rebuild (~3s) per click.
        if not reused:
            raise
        sys.stderr.write(f"[yt-dlp-daemon] {video_id} failed, re-reading cookies and retrying: {err}\n")
        _ydl_cache.pop(key, None)
        return _extract(_get_ydl(browser, deno_path), url)


def _write(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=True))
    sys.stdout.write("\n")
    sys.stdout.flush()


def main() -> int:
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
                _write({"id": req_id, "ok": True})
            elif cmd == "exit":
                _write({"id": req_id, "ok": True})
                return 0
            else:
                _write({"id": req_id, "ok": False, "error": f"unknown cmd {cmd}"})
        except Exception as err:  # noqa: BLE001
            sys.stderr.write(f"[yt-dlp-daemon] error: {traceback.format_exc()}")
            _write({"id": req_id, "ok": False, "error": str(err)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
