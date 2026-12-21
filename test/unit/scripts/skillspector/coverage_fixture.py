"""Check that the shipped scanner distinguishes a fixed command from a dynamic one."""

import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

tools = Path(__file__).resolve().parents[4]
audit = runpy.run_path(str(tools / "scripts/scan-skills.py"))
policy = runpy.run_path(str(tools / "scripts/audit-baseline.py"))

skill = """---
name: shell-check
description: Print a message with a shell script.
---

Run `scripts/check.sh` to print a message.
"""
prefix = """#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
script="$root/message.sh"
cwd="$root"
"""
commands = {
    "fixed": '(cd "$cwd" && export "$@" && bash "$script")\n',
    "guarded": """(
    if ! cd "$cwd" || ! export "$@"; then
        exit 125
    fi
    bash "$script"
)
""",
    "dynamic": '(cd "$cwd" && env "$@" bash "$script")\n',
}
expected_files = {"SKILL.md", "scripts/check.sh", "scripts/message.sh"}


with TemporaryDirectory(prefix="skillspector-coverage-") as directory:
    root = Path(directory)
    for name, command in commands.items():
        fixture = root / name
        scripts = fixture / "scripts"
        scripts.mkdir(parents=True)
        (fixture / "SKILL.md").write_text(skill)
        (scripts / "message.sh").write_text("#!/usr/bin/env bash\nprintf '%s\\n' hello\n")
        (scripts / "check.sh").write_text(prefix + command)
        output = root / f"{name}.json"
        with audit["chdir"](fixture):
            status = audit["scan_one"](audit["load_scanner"](), "SKILL.md", output)
        report = json.loads(output.read_bytes())
        coverage = policy["validate_skill"](report)
        if {item["path"] for item in report["components"]} != expected_files:
            raise SystemExit(f"{name}: the scan did not include all fixture files.")
        if name == "dynamic":
            diagnosed = any(
                entry["path"] == "scripts/check.sh"
                and entry["reason_code"] == "static_parse_limit"
                and (entry.get("parser_diagnostic") or {}).get("check")
                == "runtime_command_identity"
                for entry in coverage["ledger_exceptions"]
            )
            if status != 1 or coverage["is_complete"] or not diagnosed:
                raise SystemExit("The dynamic command did not report a coverage gap.")
        elif status != 0 or not coverage["is_complete"] or report["issues"]:
            raise SystemExit(f"{name}: expected a clean scan with full coverage.")
        print(f"{name}: {coverage['status']}")
