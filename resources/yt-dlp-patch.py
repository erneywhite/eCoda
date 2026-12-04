# Makes yt-dlp's YouTube extractor use a chosen Google account index
# (X-Goog-AuthUser / ?authuser=N) instead of the browser's default account.
#
# A browser can be signed in to several Google accounts at once. Its
# cookies cover all of them, and YouTube picks the account by index:
# webpages by the `authuser` query parameter, InnerTube calls by the
# X-Goog-AuthUser header. yt-dlp takes the index from SESSION_INDEX in the
# ytcfg of the webpage it downloaded, which without `authuser` is always
# the default account (index 0).
#
# apply(get_index) installs two hooks on YoutubeBaseInfoExtractor:
#   * _extract_session_index returns get_index() when it is > 0, so every
#     InnerTube request carries X-Goog-AuthUser: N;
#   * _download_webpage_with_retries adds authuser=N to the query of
#     youtube.com / m.youtube.com / music.youtube.com page downloads, so the
#     ytcfg (DATASYNC_ID, SESSION_INDEX) belongs to the same account.
# With index 0 both hooks fall through to the original code unchanged.
#
# get_index is called on every request, so one long-lived YoutubeDL can
# follow index changes (the daemon still keys its instances by index).
#
# Loaded by file path (importlib), not as a package: see yt-dlp-daemon.py
# and yt-dlp-run.py. Only the standard library and yt_dlp are imported.
#
# shortcut: hooks private yt-dlp methods checked against 2026.11.23; if a
# yt-dlp update renames them apply() returns False and eCoda reports that
# audio follows the browser's default account. Revisit on that warning.

import sys
import urllib.parse

_YT_PAGE_HOSTS = {"www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com"}
_MARK = "_ecoda_authuser_patched"


def _safe_index(get_index) -> int:
    try:
        n = int(get_index() or 0)
    except Exception:  # noqa: BLE001
        return 0
    return n if 0 < n < 100 else 0


def _wants_authuser(url) -> bool:
    if not isinstance(url, str):
        return False
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    if u.scheme != "https" or (u.hostname or "").lower() not in _YT_PAGE_HOSTS:
        return False
    # Public player bootstrap JS: not account-specific.
    if u.path.startswith("/iframe_api"):
        return False
    return "authuser" not in urllib.parse.parse_qs(u.query)


def apply(get_index) -> bool:
    """Installs the hooks. Returns True when they are in place."""
    try:
        from yt_dlp.extractor.youtube._base import YoutubeBaseInfoExtractor as Base
    except Exception as err:  # noqa: BLE001
        # Type only: the message of an ImportError names the module file,
        # a path under the user's home directory.
        sys.stderr.write(f"[yt-dlp-patch] youtube extractor not importable: {type(err).__name__}\n")
        return False

    if getattr(Base, _MARK, False):
        return True

    orig_session = Base.__dict__.get("_extract_session_index")
    orig_download = Base.__dict__.get("_download_webpage_with_retries")
    if not isinstance(orig_session, staticmethod) or not callable(orig_download):
        sys.stderr.write("[yt-dlp-patch] expected yt-dlp internals not found, not applied\n")
        return False
    orig_session_fn = orig_session.__func__

    def _extract_session_index(*data):
        n = _safe_index(get_index)
        if n > 0:
            return n
        return orig_session_fn(*data)

    def _download_webpage_with_retries(self, *args, **kwargs):
        n = _safe_index(get_index)
        if n > 0 and args and _wants_authuser(args[0]):
            query = kwargs.get("query")
            if query is None:
                kwargs["query"] = {"authuser": str(n)}
            elif isinstance(query, dict) and "authuser" not in query:
                kwargs["query"] = {**query, "authuser": str(n)}
        return orig_download(self, *args, **kwargs)

    Base._extract_session_index = staticmethod(_extract_session_index)
    Base._download_webpage_with_retries = _download_webpage_with_retries
    setattr(Base, _MARK, True)
    return True
