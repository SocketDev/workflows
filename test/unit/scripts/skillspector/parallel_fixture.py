import json
import runpy
import sys
import time
from pathlib import Path


def worker(manifests):
    names = manifests.read_bytes().decode().rstrip("\0").split("\0")
    (Path(names[0]).parent / "started").touch()
    deadline = time.monotonic() + 5
    while len(list(Path.cwd().glob("*/started"))) < 2:
        if time.monotonic() > deadline:
            raise SystemExit("The other worker never started")
        time.sleep(0.02)
    print(json.dumps(names))
    return 3 if names[0] == "large/SKILL.md" else 0


if __name__ == "__main__":
    if sys.argv[1] == "--worker":
        raise SystemExit(worker(Path(sys.argv[2])))
    scan = runpy.run_path(sys.argv[1])["scan_parallel"]
    scan(Path(sys.argv[2]), [sys.executable, "-I", __file__, "--worker"])
