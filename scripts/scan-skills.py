"""Run the pinned SkillSpector CLI once per tracked skill."""

import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import chdir, redirect_stderr, redirect_stdout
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
        print("Using local lists to check packages", file=sys.stderr)
    commands = distribution("skillspector").entry_points.select(
        group="console_scripts"
    )
    return commands["skillspector"].load()


class SharedInputError(ValueError):
    """The declared files could not be staged or verified."""


def scan_one(scan, manifest, output):
    declaration = Path(manifest).with_name("SKILL.inputs.json")
    if not declaration.exists() and not declaration.is_symlink():
        return run_scanner(scan, manifest, output)

    inputs = runpy.run_path(str(Path(__file__).parent / "skillspector/inputs.py"))
    report_path = Path(output).absolute()
    with tempfile.TemporaryDirectory() as temp:
        try:
            expected = inputs["project_skill"](manifest, temp)
        except (ValueError, OSError, RecursionError, subprocess.SubprocessError) as error:
            raise SharedInputError("Could not stage shared files") from error
        with chdir(temp):
            status = run_scanner(scan, manifest, report_path)
    if type(status) is not int:
        raise SharedInputError("Missing scanner status")
    if status in (0, 1):
        try:
            report = json.loads(report_path.read_bytes())
            seen = {component["path"] for component in report["components"]}
        except (ValueError, OSError, KeyError, TypeError) as error:
            raise SharedInputError("Invalid shared file coverage") from error
        if not all(isinstance(path, str) and path for path in seen) or not expected.issubset(seen):
            raise SharedInputError("Missing shared files in scan")
    return status


def run_scanner(scan, manifest, output):
    directory = os.path.dirname("./" + manifest)
    sys.argv = [
        "skillspector", "scan", directory, "--no-llm",
        "--fail-on-findings", "--fail-on-incomplete",
        "--format", "json", "--output", str(output),
    ]
    # Console entry points may return a status or raise SystemExit.
    try:
        with open(os.devnull, "w") as quiet, redirect_stdout(quiet), redirect_stderr(quiet):
            return scan()
    except SystemExit as exit_status:
        return exit_status.code


def explain_incomplete_scan(manifest, coverage):
    print(f"Incomplete scan for {manifest!r}. SkillSpector could not check all inputs. "
          "Find out what the scan missed.", file=sys.stderr)
    entries = coverage.get("ledger_exceptions")
    if isinstance(entries, list):
        codes = [entry.get("reason_code") for entry in entries if isinstance(entry, dict)]
        if "reference_missing" in codes or "reference_unresolved" in codes:
            print(f"  {manifest!r}: SkillSpector could not resolve a file reference. Check the path and case. "
                  "Does the skill make the file when it runs?", file=sys.stderr)
        if "static_parse_limit" in codes:
            print(f"  {manifest!r}: SkillSpector could not parse part of a file. Check for invalid syntax. "
                  "If the code is valid, show the tool owner how to repeat the scan in private.", file=sys.stderr)
    print(f"  {manifest!r}: Follow the skill scan guide below. Open analysis_completeness.ledger_exceptions "
          "in the private report for the file and line.", file=sys.stderr)


def explain_skill_findings(manifest, issues):
    print(f"Check the alerts for {manifest!r}. Alert count: {len(issues)}.", file=sys.stderr)
    rules = {
        "EA2": (
            "A risky step may run without consent.",
            "Who can approve it? Check the rule or command that grants access.",
        ),
        "TM1": (
            "A command may grant too much access or act on the wrong target.",
            "Check the flags and target. Limit the command to the task.",
        ),
    }
    surfaces = ("code", "instructions", "docs", "tests", "comments", "config")
    shown = set()
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        raw_code = issue.get("id")
        code = raw_code if isinstance(raw_code, str) and raw_code in rules else "Other skill alert"
        why, fix = rules.get(code, ("", "Check the rule in the private report first."))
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
            print(f"Expected a regular skill manifest: {manifest!r}. Check the path in the scanned commit. "
                  "Use a file that Git tracks. Links won't work.", file=sys.stderr)
            failure = failure or 1
            continue
        print(f"Scanning skill {manifest!r}", file=sys.stderr, flush=True)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "report.json"
            try:
                status = scan_one(scan, manifest, output)
            except SharedInputError:
                print(f"Could not check {manifest!r}. In private, check SKILL.inputs.json. "
                      "Did Git track each file? Did the scan list each one?", file=sys.stderr)
                failure = failure or 1
                continue
            except Exception:
                print(f"SkillSpector crashed for {manifest!r}. Run the private scan to check the cause.",
                      file=sys.stderr)
                failure = failure or 1
                continue
            if type(status) is int and status in (0, 1):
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
                        reason = "Git could not read the files. Check the copy used for this scan."
                    else:
                        reason = "Check the alerts and scan gaps. Do they match the exit code?"
                    print(f"Invalid skill report for {manifest!r} (exit {status}). {reason}", file=sys.stderr)
                    failure = failure or 1
                    continue
                if status and report["issues"]:
                    explain_skill_findings(manifest, report["issues"])
                elif status:
                    print(f"SkillSpector gave exit code {status} for {manifest!r} but listed no alerts. "
                          "Read the private report. Try the scan again before you edit the skill.", file=sys.stderr)
            else:
                exit_label = str(status) if type(status) is int else "non-numeric exit"
                print(f"SkillSpector could not finish for {manifest!r} ({exit_label}). "
                      "Check the tool version and try again.",
                      file=sys.stderr)
                if type(status) is not int:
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
