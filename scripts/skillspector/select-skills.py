"""Reuse trusted scan coverage for unchanged, local skill trees."""

import base64
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import time
from functools import cache
from itertools import islice
from pathlib import Path

MAX_LIST_FETCHES = 8
SHA = re.compile(r"[0-9a-f]{40}")
REPO = re.compile(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+")


def git(*args, env=None):
    return subprocess.check_output(
        ["git", *args], env=env, stderr=subprocess.DEVNULL, timeout=15
    )


def api(endpoint):
    return json.loads(subprocess.check_output(
        ["gh", "api", endpoint], stderr=subprocess.DEVNULL, timeout=8
    ))


def receipt_key(env):
    workflow = env.get("WORKFLOW_SHA", "")
    image = env.get("ImageVersion", "")
    # This repo's own PRs can edit the workflow that issues the receipt.
    if (env.get("GITHUB_REPOSITORY", "").lower() == "socketdev/workflows"
            or not SHA.fullmatch(workflow)
            or not image
            or env.get("SOCKET_LIVE_OSV") == "true"):
        return None
    return hashlib.sha256(f"{workflow}\0{image}".encode()).hexdigest()


def valid_id(value):
    return type(value) is int and value > 0


def has_receipt(repo, run, receipt, get):
    run_id, attempt = run["id"], run["run_attempt"]
    if not valid_id(run_id) or not valid_id(attempt):
        return False
    jobs = get(
        f"repos/{repo}/actions/runs/{run_id}/attempts/{attempt}/jobs"
        "?per_page=100"
    )
    for job in jobs["jobs"]:
        if (job["name"] not in {"Audit Skills", "Audit Repo Skills"}
                or job["conclusion"] != "success"):
            continue
        steps = {step["name"]: step["conclusion"] for step in job["steps"]}
        if (steps.get("Scan tracked skills") in {"success", "skipped"}
                and steps.get(f"SkillSpector coverage {receipt}") == "success"):
            return True
    return False


def trusted_base(repo, run_id, base, branch, receipt, get=api):
    endpoint = f"repos/{repo}/actions/runs"
    workflow = get(f"{endpoint}/{run_id}")["workflow_id"]
    if not valid_id(workflow):
        return False

    def runs(head):
        reply = get(f"{endpoint}?status=success&head_sha={head}&per_page=30")
        return (run for run in reply["workflow_runs"]
                if valid_id(run["workflow_id"]) and run["workflow_id"] == workflow
                and run["conclusion"] == "success"
                and run["head_sha"] == head)

    base_runs = (run for run in runs(base) if run["event"] == "merge_group"
                 or (run["event"] == "push" and run["head_branch"] == branch))
    for run in islice(base_runs, 2):
        if has_receipt(repo, run, receipt, get):
            return True

    # Squash merges replace the commit SHA, but the audited tree can be equal.
    pulls = get(f"repos/{repo}/commits/{base}/pulls?per_page=10")
    for pull in pulls:
        if (pull["merge_commit_sha"] != base or not pull["merged_at"]
                or pull["base"]["ref"] != branch):
            continue
        head = pull["head"]["sha"]
        if SHA.fullmatch(head):
            pr_runs = (run for run in runs(head)
                       if run["event"] == "pull_request")
            return any(has_receipt(repo, run, receipt, get)
                       for run in islice(pr_runs, 2))
        break
    return False


def skill_tree(commit, roots):
    return git("--literal-pathspecs", "ls-tree", "-rz", commit, "--", *roots).split(b"\0")


def fetch_list(oid, limit, timeout, env):
    # Request the raw Git blob. A path or branch could point to a different list.
    repo = env.get("GITHUB_REPOSITORY", "")
    token = env.get("GH_TOKEN")
    if not token or not REPO.fullmatch(repo) or not SHA.fullmatch(oid):
        return None
    command = [
        "curl", "--disable", "--fail", "--silent",
        "--max-time", str(min(2, timeout)),
        "--max-filesize", str(limit), "--header", "@-",
        "--header", "Accept: application/vnd.github.raw+json",
        f"https://api.github.com/repos/{repo}/git/blobs/{oid}",
    ]
    try:
        data = subprocess.check_output(
            command, input=f"Authorization: Bearer {token}\n".encode(),
            stderr=subprocess.DEVNULL, timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if len(data) > limit:
        return None
    header = f"blob {len(data)}\0".encode()
    actual = hashlib.sha1(header + data, usedforsecurity=False).hexdigest()
    return data if actual == oid else None


def shared_changes(tree, changed, roots, env):
    declarations = [entry for entry in tree if entry.endswith(b"/SKILL.inputs.json")]
    if not declarations:
        return set()
    inputs = runpy.run_path(str(Path(__file__).with_name("inputs.py")))
    local = dict(os.environ, GIT_NO_LAZY_FETCH="1")
    limit = inputs["MAX_DECLARATION"]
    remaining = MAX_LIST_FETCHES
    deadline = time.monotonic() + 3

    @cache
    def read_list(oid):
        nonlocal remaining
        try:
            if int(git("cat-file", "-s", oid, env=local)) <= limit:
                return git("cat-file", "blob", oid, env=local)
        except subprocess.CalledProcessError:
            # Keep each curl call within the shared budget. curl's minimum
            # useful timeout is one millisecond.
            timeout = deadline - time.monotonic()
            if env and remaining and timeout >= 0.001:
                remaining -= 1
                return fetch_list(oid.decode("ascii"), limit, timeout, env)
        except (ValueError, OSError, subprocess.SubprocessError):
            pass
        return None

    selected = set()
    for entry in declarations:
        metadata, name = entry.split(b"\t", 1)
        root = name.rpartition(b"/")[0]
        if root not in roots:
            continue
        data = read_list(metadata.split()[2])
        if data is None:
            selected.add(root)
            continue
        try:
            paths = inputs["parse_inputs"](data, Path(os.fsdecode(root)))
            if any(os.fsencode(path) in changed for path in paths):
                selected.add(root)
        except (ValueError, RecursionError):
            selected.add(root)
    return selected


def changed_skills(base, skills, env=None):
    roots = {skill.rpartition(b"/")[0] for skill in skills}
    # A top-level SKILL.md covers the entire repository.
    paths = [] if b"" in roots else roots
    tree = skill_tree("HEAD", paths)
    for entries in (tree, skill_tree(base, paths)):
        if any(entry.startswith((b"120000 ", b"160000 ")) for entry in entries):
            return skills
    changed = set(git(
        "diff", "--no-ext-diff", "--no-renames", "--name-only", "-z",
        base, "HEAD", "--",
    ).split(b"\0"))
    directories = set()
    for file in filter(None, changed):
        if file.rpartition(b"/")[2] == b".gitattributes":
            return skills
        while file:
            file = file.rpartition(b"/")[0]
            directories.add(file)
    directories.update(shared_changes(tree, changed, roots - directories, env))
    return [skill for skill in skills
            if skill.rpartition(b"/")[0] in directories]


def select(skills, receipt, env, cache=None):
    repo = env.get("GITHUB_REPOSITORY", "")
    run_id = env.get("GITHUB_RUN_ID", "")
    base = env.get("AUDIT_BASE_SHA", "")
    branch = env.get("DEFAULT_BRANCH", "")
    base_ref = env.get("AUDIT_BASE_REF", "").removeprefix("refs/heads/")
    event = env.get("GITHUB_EVENT_NAME")
    if (not receipt
            or event not in {"pull_request", "merge_group"}
            or not branch
            or base_ref != branch
            or not REPO.fullmatch(repo)
            or not run_id.isascii() or not run_id.isdecimal()
            or not SHA.fullmatch(base)):
        return skills

    if event == "pull_request":
        # GitHub's pull_request checkout is a merge commit with the base first.
        header = git("cat-file", "-p", "HEAD").partition(b"\n\n")[0]
        parents = [line for line in header.splitlines()
                   if line.startswith(b"parent ")]
        if len(parents) != 2 or parents[0] != b"parent " + base.encode():
            return skills

    try:
        git("cat-file", "-e", f"{base}^{{commit}}")
    except subprocess.CalledProcessError:
        credentials = f"x-access-token:{env['GH_TOKEN']}".encode()
        token = base64.b64encode(credentials).decode("ascii")
        git("fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", base, env={
            **env,
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
            "GIT_CONFIG_VALUE_0": f"AUTHORIZATION: basic {token}",
        })
    selected = changed_skills(base, skills, env)
    if selected == skills:
        return skills
    tree = git("rev-parse", f"{base}^{{tree}}").strip().decode("ascii")
    proof = f"{receipt}-{tree}"
    # Only a successful audit of this exact base tree can authorize a skip.
    if cache and cache.transfer(f"skill:{base}:{proof}", 1) == b"1":
        return selected
    return selected if trusted_base(repo, run_id, base, branch, proof) else skills


def main(path, cache=None):
    skills = [item for item in path.read_bytes().split(b"\0") if item]
    receipt = receipt_key(os.environ)
    try:
        selected = select(skills, receipt, os.environ, cache) if skills else skills
    except (
        KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError
    ):
        print("Could not verify the base audit. Scanning all tracked skills.")
        selected = skills
    if selected != skills:
        path.write_bytes(b"\0".join(selected) + (b"\0" if selected else b""))
    print(f"SkillSpector will scan {len(selected)} of {len(skills)} skills.")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        if selected:
            print("scan=true", file=output)
        if receipt and skills:
            tree = git("rev-parse", "HEAD^{tree}").strip().decode("ascii")
            print(f"receipt={receipt}-{tree}", file=output)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
