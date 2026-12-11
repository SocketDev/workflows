"""Run the pinned SkillSpector CLI once per skill in the same interpreter."""

import os
import sys
from importlib.metadata import distribution
from pathlib import Path


def scan_skills(manifests):
    commands = distribution("skillspector").entry_points.select(
        group="console_scripts"
    )
    scan = commands["skillspector"].load()
    for name in manifests.read_bytes().split(b"\0"):
        if not name:
            continue
        directory = os.path.dirname("./" + os.fsdecode(name))
        sys.argv = [
            "skillspector", "scan", directory, "--no-llm",
            "--fail-on-findings", "--fail-on-incomplete",
        ]
        # Console entry points may return a status or raise SystemExit.
        try:
            status = scan()
        except SystemExit as exit_status:
            status = exit_status.code
        if status:
            raise SystemExit(status)


if __name__ == "__main__":
    scan_skills(Path(sys.argv[1]))
