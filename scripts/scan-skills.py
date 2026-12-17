"""Run the pinned SkillSpector CLI once per tracked skill."""

import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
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
        return scan()
    except SystemExit as exit_status:
        return exit_status.code


def explain_incomplete_scan(manifest, coverage):
    print(f"Incomplete scan for {manifest!r}.", file=sys.stderr)
    entries = coverage.get("ledger_exceptions")
    if isinstance(entries, list):
        codes = [entry.get("reason_code") for entry in entries if isinstance(entry, dict)]
        if "reference_missing" in codes or "reference_unresolved" in codes:
            print("  File reference: Fix the path if it points to the wrong file. "
                  "Check the guide for files made when the skill runs.", file=sys.stderr)
        if "static_parse_limit" in codes:
            print("  Code check: Open the cited lines. If valid code still fails, "
                  "ask a scanner maintainer to check it.", file=sys.stderr)
    print("  Follow the skill scan guide below. Open analysis_completeness.ledger_exceptions "
          "in the private report for the file and line.", file=sys.stderr)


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
            print(f"Expected a regular skill manifest: {manifest!r}", file=sys.stderr)
            failure = failure or 1
            continue
        print(f"Scanning skill {manifest!r}", file=sys.stderr, flush=True)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "report.json"
            status = scan_one(scan, manifest, output)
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
                except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError):
                    print(f"Invalid skill report for {manifest!r}", file=sys.stderr)
                    failure = failure or 1
                    continue
                if status and report["issues"]:
                    print(f"Review new or changed findings for {manifest!r}", file=sys.stderr)
                elif status:
                    print(f"SkillSpector failed for {manifest!r}. Check the private report.", file=sys.stderr)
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
