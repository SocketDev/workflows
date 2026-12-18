"""Match existing reports to exact inputs without publishing private data."""

import hashlib
import json
import os
import runpy
import subprocess
import sys
from collections import defaultdict
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def baseline():
    key = digest(os.fsencode(os.getenv("GITHUB_REPOSITORY", "")))
    path = Path(__file__).with_name("baselines") / (key + ".json")
    return json.loads(path.read_text()) if path.exists() else {}


def fingerprint(name, content, findings):
    rows = sorted(json.dumps(row, sort_keys=True) for row in findings)
    return digest(json.dumps([name, digest(content), rows]).encode())


def agent_reports(root, report):
    findings = report["findings"]
    if not findings or len(findings) != report["summary"]["totalFindings"]:
        raise ValueError("Invalid AgentShield report")
    groups = defaultdict(list)
    for item in findings:
        groups[item["file"]].append(item)
    reports = {}
    for name, items in groups.items():
        path = (root / name).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError("Invalid AgentShield file")
        reports[fingerprint(name, path.read_bytes(), items)] = items
    return reports


def explain_agent_findings(reports):
    rules = {
        "instruction-override": (
            "AgentShield did not find a rule that keeps files and tool output from changing instructions.",
            "Check which guide the agent loads. Add or clarify the rule there.",
        ),
        "data-leakage": (
            "AgentShield did not find a rule against sharing secrets or private data.",
            "Check the guide the agent loads. Say what data must stay private.",
        ),
    }
    filenames = ("CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "settings.json",
                 "settings.local.json", "hooks.json", "mcp.json", ".mcp.json", "plugin.json")
    critical = [item for items in reports for item in items if item.get("severity") == "critical"]
    print("AgentShield blocked the scan. Some files with findings do not match a saved review.", file=sys.stderr)
    if critical:
        print(f"Critical alerts in those files: {len(critical)}.", file=sys.stderr)
    shown = set()
    for item in critical:
        # Report fields may contain secrets. Print only known labels and numeric lines.
        basename = Path(item["file"]).name
        where = basename if basename in filenames else "a projected Claude input"
        line = item.get("line")
        if type(line) is int and 0 < line < 1_000_000_000:
            where += f" at line {line}"
        for rule, (why, fix) in rules.items():
            if item.get("id") != f"prompt-defense-missing-{rule}-{item['file']}":
                continue
            label = f"Missing prompt defense ({rule}) in {where}"
            if label not in shown:
                print(f"  {label}. {why} {fix}", file=sys.stderr)
                shown.add(label)
            break
        else:
            label = f"Other critical alert in {where}"
            if label not in shown:
                print(f"  {label}. Check its rule and evidence in the private report.", file=sys.stderr)
                shown.add(label)
    print("In the private JSON report, check findings for the exact file, line, rule, and evidence.", file=sys.stderr)


def validate_skill(report):
    coverage = report["analysis_completeness"]
    if report["execution_successful"] is not True or coverage["execution_successful"] is not True:
        raise ValueError("Skill scan failed")
    if not isinstance(report["issues"], list) or type(coverage["is_complete"]) is not bool:
        raise ValueError("Invalid skill report")
    return coverage


def skill_report(manifest, report):
    coverage = validate_skill(report)
    tree = subprocess.check_output([
        "git", "--literal-pathspecs", "ls-tree", "-rz", "HEAD", "--",
        str(Path(manifest).parent),
    ])
    if not tree:
        raise ValueError("Missing skill tree")
    declaration = os.fsencode(Path(manifest).with_name("SKILL.inputs.json"))
    if b"\t" + declaration + b"\0" in tree:
        inputs = runpy.run_path(str(Path(__file__).parent / "skillspector/inputs.py"))
        shared, _ = inputs["tracked_inputs"](manifest)
        tree += b"\0shared-inputs\0" + shared
    rows = [[coverage["status"], sorted(coverage["limitations"])]]
    for issue in report["issues"]:
        rows.append([issue[key] for key in (
            "category", "severity", "finding", "match_fingerprint", "occurrences",
        )])
    return fingerprint(manifest, tree, rows)


if __name__ == "__main__":
    root, path, status = sys.argv[1:]
    known = baseline().get("agentshield")
    if status == "2":
        try:
            reports = agent_reports(Path(root), json.loads(Path(path).read_bytes()))
        except Exception:
            # Never print scanner data or exceptions containing credentials.
            sys.exit("Invalid AgentShield report. A scan blocked, but the findings do not match the projected files "
                     "or report counts. Repeat the private scan at the commit shown below.")
        accepted = set(known or [])
        if accepted:
            print(f"AgentShield files with existing findings: {len(accepted.intersection(reports))}")
            if accepted.issuperset(reports):
                sys.exit(0)
        explain_agent_findings(items for key, items in reports.items() if key not in accepted)
    sys.exit(int(status))
