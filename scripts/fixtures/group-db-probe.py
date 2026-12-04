# Helper for scripts/test-browser-profiles.mjs: builds a synthetic Firefox
# profile-group database the way a running Firefox leaves it (WAL mode, rows
# still only in the -wal file, a writer connection open), then runs the
# reader script from main (argv[1]) on it plus a missing path, and prints
# the reader's output. Synthetic names only.
# Run by the test only: python -I group-db-probe.py '<reader script>' <tmp dir>
import os
import sqlite3
import subprocess
import sys

script = sys.argv[1]
tmp = sys.argv[2]
db = os.path.join(tmp, "Profile Groups", "ab12.sqlite")
os.makedirs(os.path.dirname(db), exist_ok=True)

con = sqlite3.connect(db)
con.execute("PRAGMA journal_mode=WAL")
con.execute("PRAGMA wal_autocheckpoint=0")
con.execute(
    "CREATE TABLE Profiles (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,"
    " avatar TEXT, themeId TEXT, themeFg TEXT, themeBg TEXT)"
)
con.commit()
con.execute("INSERT INTO Profiles (path, name) VALUES (?, ?)", ("Profiles\\aaaa.default-release", "Main"))
con.execute("INSERT INTO Profiles (path, name) VALUES (?, ?)", ("Profiles\\bbbb.Профиль 1", "Второй [x]"))
con.commit()
assert os.path.getsize(db + "-wal") > 0, "rows are expected in the WAL"

missing = os.path.join(tmp, "Profile Groups", "none.sqlite")
r = subprocess.run(
    [sys.executable, "-I", "-c", script, db, missing],
    capture_output=True,
    timeout=60,
)
con.close()
sys.stderr.buffer.write(r.stderr)
if r.returncode != 0:
    sys.exit(r.returncode)
sys.stdout.buffer.write(r.stdout)
