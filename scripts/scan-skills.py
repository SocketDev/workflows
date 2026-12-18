"""Run the pinned SkillSpector CLI once per tracked skill."""

import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import redirect_stderr, redirect_stdout
from importlib.metadata import distribution
from pathlib import Path


def balanced_shards(names):
    directories = {name: Path(os.fsdecode(name)).parent for name in names}
    sizes = dict.fromkeys(directories.values(), 0)
    roots = sorted(map(str, sizes))
    # Use tracked file sizes to start large skills early on both workers.
    tree = subprocess.check_output([
        "git", "--literal-pathspecs", "ls-tree", "-rlz", "HEAD", "--",
        *([] if "." in roots else roots),
    ])
    for entry in tree.split(b"\0"):
        if not entry:
            continue
        metadata, name = entry.split(b"\t", 1)
        mode, kind, _, size = metadata.split()
        if kind != b"blob" or mode == b"120000":
            continue
        for directory in Path(os.fsdecode(name)).parents:
            if directory in sizes:
                sizes[directory] += int(size)

    shards = [[], []]
    weights = [0, 0]
    for name in sorted(names, key=lambda name: sizes[directories[name]], reverse=True):
        index = min(range(2), key=lambda index: (weights[index], len(shards[index])))
        shards[index].append(name)
        weights[index] += sizes[directories[name]]
    return shards


def scan_shard(command, inputs, output):
    with output.open("wb") as log:
        return subprocess.run([*command, str(inputs)], stdout=log).returncode


def scan_parallel(manifests, command):
    names = [name for name in manifests.read_bytes().split(b"\0") if name]
    if len(names) < 2:
        scan_skills(manifests)
        return

    with tempfile.TemporaryDirectory() as temp, ThreadPoolExecutor(max_workers=2) as pool:
        pending = {}
        for index, shard in enumerate(balanced_shards(names)):
            inputs = Path(temp) / f"inputs-{index}"
            output = Path(temp) / f"output-{index}"
            inputs.write_bytes(b"\0".join(shard) + b"\0")
            # Replay each completed worker's report as a block. Progress stays live on stderr.
            pending[pool.submit(scan_shard, command, inputs, output)] = output
        failure = 0
        for future in as_completed(pending):
            code = future.result()
            with pending[future].open("rb") as report:
                shutil.copyfileobj(report, sys.stdout.buffer)
                sys.stdout.flush()
            if code:
                failure = failure or (code if code > 0 else 128 - code)
        if failure:
            raise SystemExit(failure)


def local_query(packages, ecosystem, **options):
    # Uncovered packages go through SkillSpector's bundled advisory tables.
    return [[] for _ in packages]


def load_scanner():
    from skillspector.nodes.analyzers import static_patterns_supply_chain as supply

    if os.environ.get("SOCKET_LIVE_OSV") != "true":
        if not callable(supply.query_batch):
            raise RuntimeError("Unsupported SkillSpector OSV provider")
        supply.query_batch = local_query
        print("Using bundled dependency advisories only", file=sys.stderr)
    commands = distribution("skillspector").entry_points.select(
        group="console_scripts"
    )
    return commands["skillspector"].load()


def scan_one(scan, manifest, output=None):
    directory = os.path.dirname("./" + manifest)
    sys.argv = [
        "skillspector", "scan", directory, "--no-llm",
        "--fail-on-findings", "--fail-on-incomplete",
    ]
    if output:
        sys.argv.extend(["--format", "json", "--output", str(output)])
    # Console entry points may return a status or raise SystemExit.
    try:
        with open(os.devnull, "w") as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
            return scan()
    except SystemExit as exit_status:
        return exit_status.code


def explain_incomplete_scan(manifest, coverage):
    print(f"Incomplete scan for {manifest!r}. SkillSpector could not check all inputs. "
          "The coverage gap needs review before this check can pass.", file=sys.stderr)
    entries = coverage.get("ledger_exceptions")
    if isinstance(entries, list):
        codes = [entry.get("reason_code") for entry in entries if isinstance(entry, dict)]
        if "reference_missing" in codes or "reference_unresolved" in codes:
            print(f"  {manifest!r}: SkillSpector could not resolve a file reference. Check the path and case. "
                  "If the file is generated at runtime, check how the skill declares it.", file=sys.stderr)
        if "static_parse_limit" in codes:
            print(f"  {manifest!r}: SkillSpector could not parse part of a file. Check for invalid syntax. "
                  "If the syntax is valid, share a private reproduction with a scanner maintainer.", file=sys.stderr)
    print(f"  {manifest!r}: Follow the skill scan guide below. Open analysis_completeness.ledger_exceptions "
          "in the private report for the file and line.", file=sys.stderr)


def explain_skill_findings(manifest, issues):
    print(f"Review new or changed findings for {manifest!r}. The scan finished, but "
          f"{len(issues)} alerts need review.", file=sys.stderr)
    rules = {
        "EA2": (
            "SkillSpector flagged text or code that may let a risky step run without approval.",
            "Check who can approve that step. Change only the instruction or command that grants the access.",
        ),
        "TM1": (
            "SkillSpector flagged a command or argument that may grant broad access or act on the wrong target.",
            "Check the actual command, flags, and target. Narrow them if the action reaches further than intended.",
        ),
    }
    surfaces = ("code", "instructions", "docs", "tests", "comments", "config")
    shown = set()
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        raw_code = issue.get("id")
        code = raw_code if isinstance(raw_code, str) and raw_code in rules else "Other skill alert"
        why, fix = rules.get(code, ("", "Use the private report to check the rule before changing the skill."))
        surface = issue.get("surface")
        kind = f" ({surface})" if surface in surfaces else ""
        location = issue.get("location")
        where = " in the skill folder"
        if isinstance(location, dict):
            where = " in SKILL.md" if location.get("file") == "SKILL.md" else " in a skill file"
            line = location.get("start_line")
            if type(line) is int and 0 < line < 1_000_000_000:
                where += f" at line {line}"
        severity = issue.get("severity")
        level = f" ({severity})" if severity in ("LOW", "MEDIUM", "HIGH", "CRITICAL") else ""
        details = f"{why} {fix}" if why else fix
        message = f"  {manifest!r}: {code}{level}{where}{kind}. {details}"
        if message not in shown:
            print(message, file=sys.stderr)
            shown.add(message)
    print(f"  {manifest!r}: In the private JSON report, check issues[].id and issues[].location "
          "for the exact rule, file, and line.", file=sys.stderr)


def scan_skills(manifests):
    scan = load_scanner()
    policy = runpy.run_path(str(Path(__file__).with_name("audit-baseline.py")))
    saved = policy["baseline"]()
    known = set(saved.get("skillspector", []))
    incomplete = set(saved.get("skillspector-incomplete", []))
    failure = None
    for name in manifests.read_bytes().split(b"\0"):
        if not name:
            continue
        manifest = os.fsdecode(name)
        file = Path(manifest)
        if file.is_symlink() or not file.is_file():
            print(f"Expected a regular skill manifest: {manifest!r}. The selected path is missing or is not "
                  "a regular file. Check that the audited commit tracks the skill at that exact path.", file=sys.stderr)
            failure = failure or 1
            continue
        print(f"Scanning skill {manifest!r}", file=sys.stderr, flush=True)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "report.json"
            try:
                status = scan_one(scan, manifest, output)
            except Exception:
                print(f"SkillSpector crashed for {manifest!r}. Run the private scan to check the cause.",
                      file=sys.stderr)
                failure = failure or 1
                continue
            if status in (0, 1):
                try:
                    report = json.loads(output.read_bytes())
                    coverage = policy["validate_skill"](report)
                    if status == 0 and (report["issues"] or not coverage["is_complete"]):
                        raise ValueError("Inconsistent scan status")
                    if coverage["is_complete"]:
                        accepted = known if report["issues"] else ()
                        message = f"Existing findings for {manifest!r}: {len(report['issues'])}"
                    else:
                        accepted = incomplete
                        message = f"Saved incomplete scan for {manifest!r}: {len(report['issues'])} findings"
                    if (status == 1 and accepted
                            and policy["skill_report"](manifest, report) in accepted):
                        print(message)
                        continue
                    if not coverage["is_complete"]:
                        explain_incomplete_scan(manifest, coverage)
                        failure = failure or 1
                        continue
                except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
                    if isinstance(error, FileNotFoundError):
                        reason = "The scanner did not write a report. Check its install and inputs."
                    elif isinstance(error, json.JSONDecodeError):
                        reason = "The scanner wrote invalid JSON. Check the pinned tool and retry."
                    elif isinstance(error, subprocess.CalledProcessError):
                        reason = "Git could not read the files for the saved-review check. Check the checkout."
                    else:
                        reason = "The report lacks valid findings or coverage data, or conflicts with the exit status."
                    print(f"Invalid skill report for {manifest!r} (exit {status}). {reason}", file=sys.stderr)
                    failure = failure or 1
                    continue
                if status and report["issues"]:
                    explain_skill_findings(manifest, report["issues"])
                elif status:
                    print(f"SkillSpector returned exit {status} for {manifest!r} without reporting a finding. "
                          "Check the private report and reproduce the scan before editing the skill.", file=sys.stderr)
            elif status:
                exit_label = str(status) if type(status) is int else "non-numeric exit"
                print(f"SkillSpector could not finish for {manifest!r} ({exit_label}). "
                      "The job has no verified result for this skill. Check the pinned install and retry.",
                      file=sys.stderr)
                if not isinstance(status, int):
                    status = 1
        if status and not failure:
            failure = status
    if failure:
        raise SystemExit(failure)


if __name__ == "__main__":
    manifests = Path(sys.argv[1])
    if sys.argv[2:] == ["--parallel"]:
        scan_parallel(manifests, [sys.executable, "-I", "-B", str(Path(__file__).resolve())])
    else:
        scan_skills(manifests)
