"""Run the pinned SkillSpector CLI once per skill in the same interpreter."""

import json
import os
import runpy
import tempfile
import sys
from importlib.metadata import distribution
from pathlib import Path


def local_query(packages, ecosystem, **options):
    # Uncovered packages go through SkillSpector's bundled advisory tables.
    return [[] for _ in packages]


def scan_skills(manifests):
    from skillspector.nodes.analyzers import static_patterns_supply_chain as supply

    if os.environ.get("SOCKET_LIVE_OSV") != "true":
        if not callable(supply.query_batch):
            raise RuntimeError("Unsupported SkillSpector OSV provider")
        supply.query_batch = local_query
        print("Using bundled dependency advisories only", file=sys.stderr)
    commands = distribution("skillspector").entry_points.select(
        group="console_scripts"
    )
    scan = commands["skillspector"].load()
    policy = runpy.run_path(str(Path(__file__).with_name("audit-baseline.py")))
    known = policy["baseline"]().get("skillspector")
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
        directory = os.path.dirname("./" + manifest)
        sys.argv = [
            "skillspector", "scan", directory, "--no-llm",
            "--fail-on-findings", "--fail-on-incomplete",
        ]
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "report.json"
            if known:
                sys.argv.extend(["--format", "json", "--output", str(output)])
            # Console entry points may return a status or raise SystemExit.
            try:
                status = scan()
            except SystemExit as exit_status:
                status = exit_status.code
            if known and status in (0, 1):
                if not output.is_file():
                    failure = failure or 1
                    continue
                report = json.loads(output.read_bytes())
                key = policy["skill_report"](manifest, report)
                if status == 1 and key in known:
                    print(f"Existing findings for {manifest!r}: {len(report['issues'])}, "
                          f"coverage: {report['analysis_completeness']['status']}")
                    continue
                if status:
                    print(f"Review new or changed findings for {manifest!r}", file=sys.stderr)
        if status and not failure:
            failure = status
    if failure:
        raise SystemExit(failure)


if __name__ == "__main__":
    scan_skills(Path(sys.argv[1]))
