"""Preview one audit change. Never edit a baseline or print scanner evidence."""

import argparse
import json
import os
import re
import runpy
import subprocess
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

scripts = Path(__file__).resolve().parent
policy = runpy.run_path(str(scripts / "audit-baseline.py"))
digest = policy["digest"]


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, timeout=30)


def check_target(target, sha, tool, name):
    if target.is_symlink() or not target.is_dir():
        sys.exit("Use a clean copy in the review folder.")
    os.chdir(target)
    if (git("rev-parse", "--show-prefix").strip() or git("rev-parse", "HEAD").strip() != sha.encode()
            or git("status", "--porcelain", "--ignored")):
        sys.exit("Get a clean copy of the commit the job checked.")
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


def skill_report(work, manifest):
    report = read_report(work, "skill")
    coverage = policy["validate_skill"](report)
    if not coverage["is_complete"]:
        sys.exit("The scan missed part of the skill. Check the gaps in the private report first.")
    pins = json.loads((scripts.parent / ".config/security-tools/manifest.json").read_bytes())
    if (report["metadata"]["skillspector_version"] != pins["skillspector"]["version"]
            or report["skill"]["origin"]["source"] != os.path.dirname("./" + manifest)):
        sys.exit("Scan the same skill again with the pinned tool.")
    return report


def skill_hash(work, manifest):
    report = skill_report(work, manifest)
    if not report["issues"]:
        sys.exit("No alerts found. Check the skill path and commit ID.")
    return policy["skill_report"](manifest, report)


def scan_into(reports, tool, name):
    reports.mkdir(mode=0o700)
    # A scanner may write private findings even when asked for JSON.
    result = subprocess.run(
        [sys.executable, "-I", "-B", scripts / "scan-for-review.py", reports, tool, name],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=900,
    )
    if result.returncode:
        sys.exit("Scan failed. Check the tool setup and use a fresh review folder.")


def finding_keys(issue):
    location = issue["location"]
    occurrences = issue["occurrences"]
    fingerprint = issue["match_fingerprint"]
    if not isinstance(occurrences, list) or not occurrences:
        raise ValueError("Missing occurrences")
    sites = [location, *occurrences]
    if any(type(site["start_line"]) is not int for site in sites):
        raise ValueError("Invalid location")
    required = [issue["id"], issue["severity"], *(site["file"] for site in sites)]
    if fingerprint is not None:
        required.append(fingerprint)
    if not all(isinstance(value, str) and value for value in required):
        raise ValueError("Missing finding identity")
    if any(value is not None and not isinstance(value, str) for value in (issue["category"], issue["finding"])):
        raise ValueError("Invalid evidence")

    group = (issue["id"], location["file"])
    if fingerprint is None:
        # Without a stable match, require everything except the per-run ID to agree.
        evidence = {key: value for key, value in issue.items() if key != "finding_id"}
    else:
        files = sorted(site["file"] for site in occurrences)
        evidence = [fingerprint, issue["category"], issue["severity"], issue["finding"], files]
    return group, json.dumps(evidence, sort_keys=True), json.dumps(sites, sort_keys=True)


def compare_findings(before, after):
    # Each key narrows a rule and file by evidence, then by exact location.
    # Consume exact matches first so a repeated alert cannot hide a deletion.
    base = {i: finding_keys(issue) for i, issue in enumerate(before)}
    head = {i: finding_keys(issue) for i, issue in enumerate(after)}

    def groups(items, key):
        result = defaultdict(list)
        for index, keys in items.items():
            result[key(keys)].append(index)
        return result

    def pair(key, *, exact=False):
        left, right = groups(base, key), groups(head, key)
        pairs = []
        for group, old in left.items():
            new = right.get(group, [])
            if not exact and (len(old) != 1 or len(new) != 1):
                continue  # Multiple possible moves or changes. Leave them separate.
            for i, j in zip(old, new):
                pairs.append([i, j])
                del base[i], head[j]
        return pairs

    same = pair(lambda keys: keys, exact=True)
    moved = pair(lambda keys: keys[:2])
    changed = pair(lambda keys: keys[0])
    return {
        "added": list(head),
        "removed": list(base),
        "changed": changed,
        "unchanged": sorted(same + moved, key=lambda item: item[1]),
    }


def compare_skill(work, sha, base, manifest):
    if not re.fullmatch(r"[0-9a-f]{40}", base):
        sys.exit("Use the full base commit ID.")
    try:
        if git("cat-file", "-t", base).strip() != b"commit":
            sys.exit("Pick a commit for the base.")
    except subprocess.CalledProcessError:
        sys.exit("Fetch the base commit in the target repo first.")
    if not git("--literal-pathspecs", "ls-tree", "-z", base, "--", manifest):
        sys.exit("The skill path is missing from the base. Check the PR copy on its own.")
    folder = work / "comparison"
    if folder.exists() or folder.is_symlink():
        sys.exit("Use a new folder for each pair of scans.")
    folder.mkdir(mode=0o700)
    checkout = folder / "checkout"
    git("worktree", "add", "--quiet", "--detach", str(checkout), base)
    issues = {}
    for side, target, commit in (("base", checkout, base), ("head", work / "target", sha)):
        print(f"Checking {side} skill.", file=sys.stderr)
        check_target(target, commit, "skill", manifest)
        scan_into(folder / side, "skill", manifest)
        issues[side] = skill_report(folder / side, manifest)["issues"]
    changes = compare_findings(issues["base"], issues["head"])
    with (folder / "changes.json").open("x") as stream:
        json.dump({"base": base, "head": sha, **changes}, stream, indent=2)
        stream.write("\n")
    print(", ".join(f"{len(items)} {label}" for label, items in changes.items()))
    print("Read comparison/changes.json and both reports in private. This step gives no review hash.")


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
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--scan", action="store_true", help="save private reports before review")
    mode.add_argument("--compare", metavar="BASE_SHA", help="see which skill alerts changed since a local commit")
    args = parser.parse_args()
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", args.repo, re.ASCII):
        sys.exit("Use the repo name in owner/repo form.")
    work = args.work.resolve()
    check_target(work / "target", args.sha, args.tool, args.file)
    if args.compare is not None:
        if args.tool != "skill":
            parser.error("--compare requires a skill")
        compare_skill(work, args.sha, args.compare, args.file)
        return
    repo = args.repo.encode()
    reports = work / "reports"
    if not args.scan and not reports.is_dir():
        sys.exit("Run the same command with --scan first. Read the reports in private.")
    if args.scan:
        if reports.exists() or reports.is_symlink():
            sys.exit("This folder has reports. Scan in a new folder.")
        scan_into(reports, args.tool, args.file)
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
        print("Read the JSON reports in private. Check each alert.")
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
        sys.exit("Time ran out. Check which tool stalled. Then try again.")
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError):
        sys.exit("Could not check the files or report. Scan a fresh copy in private.")
