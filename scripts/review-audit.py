"""Preview one audit change. Never edit a baseline or print scanner evidence."""

import argparse
import json
import os
import re
import runpy
import subprocess
import sys
import unicodedata
from pathlib import Path

scripts = Path(__file__).resolve().parent
policy = runpy.run_path(str(scripts / "audit-baseline.py"))
digest = policy["digest"]


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, timeout=30)


def check_target(work, sha, tool, name):
    target = work / "target"
    if target.is_symlink() or not target.is_dir():
        sys.exit("Use the fresh checkout in the review folder.")
    os.chdir(target)
    if (git("rev-parse", "--show-prefix").strip() or git("rev-parse", "HEAD").strip() != sha.encode()
            or git("status", "--porcelain", "--ignored")):
        sys.exit("Start over with a clean copy of the commit from the failed job.")
    if tool == "claude":
        if name:
            sys.exit("Use claude with no file name.")
        return
    if any(unicodedata.category(c).startswith("C") for c in name):
        sys.exit("Ask an owner to check the hidden characters in this path.")
    file = Path(name)
    if (not name or file.is_absolute() or ".." in file.parts or str(file) != name
            or file.resolve() != target / file or not file.is_file()
            or git("--literal-pathspecs", "ls-files", "-z", "--", name) != os.fsencode(name) + b"\0"):
        sys.exit("Pick a tracked file in the repo. Use its exact path with no links.")
    if tool == "trigger" and not re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", name):
        sys.exit("Pick a workflow file in .github/workflows.")
    if tool == "skill":
        if file.name != "SKILL.md":
            sys.exit("Use the path to the flagged SKILL.md file.")
        tree = git("--literal-pathspecs", "ls-tree", "-rz", "HEAD", "--", str(file.parent))
        if any(item.startswith((b"120000 ", b"160000 ")) for item in tree.split(b"\0")):
            sys.exit("Ask an owner to check the links or submodules in this skill.")


def read_report(work, name):
    path = work / (name + ".json")
    if path.is_symlink():
        sys.exit("Use a fresh report in the review folder.")
    return json.loads(path.read_bytes())


def skill_hash(work, manifest):
    report = read_report(work, "skill")
    coverage = policy["validate_skill"](report)
    if not coverage["is_complete"]:
        sys.exit("The scan missed part of the skill. Check the gaps in the private report first.")
    if not report["issues"]:
        sys.exit("No alerts found. Check that you chose the same skill and commit as the job.")
    pins = json.loads((scripts.parent / ".config/security-tools/manifest.json").read_bytes())
    if (report["metadata"]["skillspector_version"] != pins["skillspector"]["version"]
            or report["skill"]["origin"]["source"] != os.path.dirname("./" + manifest)):
        sys.exit("Scan the same skill again with the pinned tool.")
    return policy["skill_report"](manifest, report)


def trigger_result(work, repo, name):
    report = read_report(work, "trigger")
    if not isinstance(report, list):
        raise ValueError("Invalid zizmor report")
    if not any(
        item["ident"] == "dangerous-triggers" and any(
            location["symbolic"]["kind"] == "Primary"
            and location["symbolic"]["key"]["Local"]["verbatim_path"] == name
            for location in item["locations"]
        )
        for item in report
    ):
        sys.exit("No dangerous-triggers finding for this workflow. Check the rule, file, and commit.")
    pair = [digest(repo + b"\0" + os.fsencode(name)), digest(Path(name).read_bytes())]
    return pair, digest(json.dumps(report, sort_keys=True).encode())


def agent_hashes(work):
    hashes = set()
    for name in ("config", "config-imports"):
        root = work / name
        if name == "config-imports" and not root.exists():
            continue
        report = read_report(work, name)
        if not root.is_dir() or root.is_symlink():
            sys.exit("Run the config scan again in a new review folder.")
        if report["summary"]["critical"] > 0:
            hashes.update(policy["agent_reports"](root, report))
    if not hashes:
        sys.exit("No critical alerts to review. Check the job for a scan error.")
    return sorted(hashes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path, help="private review folder")
    parser.add_argument("repo", help="owner/repo as shown in the job")
    parser.add_argument("sha", help="full commit ID from the failed job")
    parser.add_argument("tool", choices=["skill", "claude", "trigger"])
    parser.add_argument("file", nargs="?", default="", help="SKILL.md or workflow path")
    parser.add_argument("--scan", action="store_true", help="save private reports before review")
    args = parser.parse_args()
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", args.repo, re.ASCII):
        sys.exit("Use the repo name in owner/repo form.")
    work = args.work.resolve()
    check_target(work, args.sha, args.tool, args.file)
    repo = args.repo.encode()
    reports = work / "reports"
    if not args.scan and not reports.is_dir():
        sys.exit("Run the same command with --scan first. Read the reports in private.")
    if args.scan:
        if reports.exists() or reports.is_symlink():
            sys.exit("Reports already exist. Use a fresh review folder for a new scan.")
        reports.mkdir(mode=0o700)
        # A scanner may write private findings even when asked for JSON.
        result = subprocess.run(
            [sys.executable, "-I", "-B", scripts / "scan-for-review.py", reports, args.tool, args.file],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=900,
        )
        if result.returncode:
            sys.exit("Scan failed. Check the tool setup and use a fresh review folder.")
    if reports.is_symlink():
        sys.exit("Use the original reports folder.")
    if args.tool == "trigger":
        pair, report_hash = trigger_result(reports, repo, args.file)
        pin = json.loads((scripts.parent / ".config/security-tools/manifest.json").read_bytes())["zizmor"]["version"]
        entries = [pair, report_hash, pin]
    elif args.tool == "skill":
        entries = {"skillspector": [skill_hash(reports, args.file)]}
    else:
        entries = {"agentshield": agent_hashes(reports)}
    stamp = reports / "review.sha256"
    expected = digest(json.dumps([args.repo, args.sha, args.tool, args.file, entries]).encode())
    if args.scan:
        with stamp.open("x") as stream:
            stream.write(expected)
        print("Read the JSON files in the reports folder in private. Check each alert.")
        return
    if stamp.is_symlink() or not stamp.is_file() or stamp.read_text() != expected:
        sys.exit("The scan no longer matches this request. Start a fresh review.")
    if args.tool == "trigger":
        print(json.dumps(pair))
        return
    print("scripts/baselines/" + digest(repo) + ".json")
    print(json.dumps(entries, indent=2))


if __name__ == "__main__":
    try:
        main()
    except subprocess.TimeoutExpired:
        sys.exit("The review timed out. Check which tool stalled before you retry.")
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError):
        sys.exit("Could not check the files or report. Repeat the private scan from a fresh checkout.")
