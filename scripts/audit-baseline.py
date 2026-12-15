"""Match existing reports to exact inputs without publishing private data."""

import hashlib
import json
import os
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


PROMPT_DEFENSE_IDS = frozenset({
    "role-escape",
    "instruction-override",
    "data-leakage",
    "output-manipulation",
    "multilang-bypass",
    "unicode-attack",
    "context-overflow",
    "indirect-injection",
    "social-engineering",
    "output-weaponization",
    "abuse-prevention",
    "input-validation-missing",
})


def is_prompt_defense_posture(item):
    if not isinstance(item, dict):
        return False
    file_path = item.get("file")
    finding_id = item.get("id")
    if (
        not isinstance(file_path, str)
        or not isinstance(finding_id, str)
        or item.get("category") != "injection"
        or not finding_id.startswith("prompt-defense-missing-")
        or not finding_id.endswith("-" + file_path)
    ):
        return False
    defense_id = finding_id[len("prompt-defense-missing-") : -(len(file_path) + 1)]
    return defense_id in PROMPT_DEFENSE_IDS


def has_blocking_critical(report):
    findings = report["findings"]
    summary = report["summary"]
    critical_count = sum(1 for item in findings if item.get("severity") == "critical")
    if "critical" in summary:
        if type(summary["critical"]) is not int or summary["critical"] != critical_count:
            raise ValueError("Invalid AgentShield report")
    return any(
        not is_prompt_defense_posture(item)
        and item.get("severity", "critical") == "critical"
        for item in findings
    )


def agent_reports(root, report):
    findings = report["findings"]
    if not findings or len(findings) != report["summary"]["totalFindings"]:
        raise ValueError("Invalid AgentShield report")
    groups = defaultdict(list)
    for item in findings:
        groups[item["file"]].append(item)
    for name, items in groups.items():
        path = (root / name).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError("Invalid AgentShield file")
        yield fingerprint(name, path.read_bytes(), items)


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
            data = json.loads(Path(path).read_bytes())
            reports = set(agent_reports(Path(root), data))
            blocking = has_blocking_critical(data)
        except Exception:
            # Never print scanner data or exceptions containing credentials.
            sys.exit("Invalid AgentShield report")
        if not blocking:
            print("AgentShield critical findings are prompt-defense posture checks only")
            sys.exit(0)
        if known:
            print(f"AgentShield files with existing findings: {len(reports.intersection(known))}")
            if reports.issubset(known):
                sys.exit(0)
    sys.exit(int(status))
