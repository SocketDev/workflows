"""Private scan worker for review-audit.py. Run from the checked commit."""

import json
import os
import runpy
import subprocess
import sys
from pathlib import Path

scripts = Path(__file__).resolve().parent


def skill(work, manifest):
    scan = runpy.run_path(str(scripts / "scan-skills.py"))
    # A local review must not send package names to a remote service.
    os.environ.update(SOCKET_LIVE_OSV="false", OTEL_SDK_DISABLED="true", LANGSMITH_TRACING="false")
    output = work / "skill.json"
    status = scan["scan_one"](scan["load_scanner"](), manifest, output)
    if status not in (0, 1):
        sys.exit(1)
    report = json.loads(output.read_bytes())
    blocked = bool(report["issues"]) or not report["analysis_completeness"]["is_complete"]
    if status != int(blocked):
        sys.exit(1)


def claude(work):
    # Match the Select scanners step, including nested plugin files.
    patterns = [
        "**/CLAUDE.md", "**/CLAUDE.local.md", "**/.claude/**", "**/.claude-plugin/*.json",
        "**/hooks/hooks.json", "**/.mcp.json", "**/mcp.json", "**/.claude.json",
    ]
    files = work / "claude-files"
    with files.open("xb") as stream:
        subprocess.run(["git", "ls-files", "-z", "--", *[":(glob)" + p for p in patterns]],
                       stdout=stream, check=True)
    config = work / "config"
    subprocess.run(["node", scripts / "project-claude-files.mts", Path.cwd(), files, config],
                   cwd=scripts.parent, check=True)
    scanner = scripts.parent / ".config/security-tools/agentshield/node_modules/.bin/agentshield"
    for folder in (config, work / "config-imports"):
        if folder.is_dir():
            with folder.with_suffix(".json").open("xb") as stream:
                result = subprocess.run([scanner, "scan", "--path", folder, "--format", "json"],
                                        cwd=scripts.parent, stdout=stream)
            if result.returncode not in (0, 2):
                sys.exit(1)


def trigger(work, name):
    pin = json.loads((scripts.parent / ".config/security-tools/manifest.json").read_bytes())["zizmor"]["version"]
    scanner = work.parent / "linters/bin/zizmor"
    if subprocess.check_output([scanner, "--version"]).strip() != f"zizmor {pin}".encode():
        sys.exit(1)
    with (work / "trigger.json").open("xb") as stream:
        result = subprocess.run([
            scanner, "--offline", "--no-config", "--no-ignores",
            "--min-severity", "medium", "--format", "json-v1", "--", name,
        ], stdout=stream)
    if result.returncode not in (13, 14) and (
            result.returncode != 0 or json.loads((work / "trigger.json").read_bytes()) != []):
        sys.exit(1)


if __name__ == "__main__":
    work = Path(sys.argv[1])
    if sys.argv[2] == "skill":
        skill(work, sys.argv[3])
    elif sys.argv[2] == "trigger":
        trigger(work, sys.argv[3])
    elif sys.argv[2] == "claude":
        claude(work)
    else:
        sys.exit("Use review-audit.py to start a scan.")
