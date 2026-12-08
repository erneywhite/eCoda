# Per-call yt-dlp launcher: python yt-dlp-run.py <zipapp> <yt-dlp args...>
#
# Same as running the zipapp directly, except that the Google account index
# from env ECODA_AUTHUSER (default 0) is applied first through
# yt-dlp-patch.py, so audio, downloads and the login check use the account
# picked in eCoda. If the patch can't be applied, yt-dlp still runs on the
# browser's default account (a warning goes to stderr).

import importlib.util
import os
import sys

if len(sys.argv) < 2:
    sys.stderr.write("usage: yt-dlp-run.py <yt-dlp-zipapp-path> [args...]\n")
    sys.exit(2)

ZIPAPP_PATH = sys.argv[1]
ARGS = sys.argv[2:]
sys.path.insert(0, ZIPAPP_PATH)


def _authuser() -> int:
    try:
        n = int(os.environ.get("ECODA_AUTHUSER", "0"))
    except ValueError:
        return 0
    return n if 0 <= n < 100 else 0


def _load_patch():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "yt-dlp-patch.py")
    spec = importlib.util.spec_from_file_location("ecoda_ytdlp_patch", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    # Index 0 is applied too: without it yt-dlp follows the account the
    # browser used last (see yt-dlp-patch.py).
    index = _authuser()
    try:
        ok = _load_patch().apply(lambda: index)
    except Exception as err:  # noqa: BLE001
        sys.stderr.write(f"[yt-dlp-patch] failed to load: {err}\n")
        ok = False
    if not ok:
        sys.stderr.write("[yt-dlp-patch] not applied; using the browser's default account\n")
    import yt_dlp  # noqa: E402

    # yt-dlp reads its program name from argv[0] for messages only.
    sys.argv = [ZIPAPP_PATH, *ARGS]
    yt_dlp.main(ARGS)


if __name__ == "__main__":
    main()
