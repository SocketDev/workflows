import { execFileSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../../helpers/repo.mts'

const script = path.join(repoRoot, 'scripts/skillspector/select-skills.py')

function python(code: string, cwd: string, ...args: string[]) {
  return JSON.parse(execFileSync('python3.12', [
    '-I', '-B', '-S', '-c',
    [
      'import json, runpy, sys',
      'select = runpy.run_path(sys.argv[1])',
      code,
    ].join('\n'),
    script, ...args,
  ], { cwd, encoding: 'utf8' }))
}

test('selects skill changes, including parents and deletions', async () => {
  const { root } = await temporaryRepo()
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  function write(file: string, contents = '') {
    const dest = path.join(root, file)
    mkdirSync(path.dirname(dest), { recursive: true })
    writeFileSync(dest, contents)
  }
  function commit() {
    git('add', '-A')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit',
      '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  const skills = [
    'SKILL.md', 'a/SKILL.md', 'a/nested/SKILL.md', 'a/nested2/SKILL.md',
    '-unchanged\n/SKILL.md',
  ]
  for (const skill of skills) write(skill)
  write('a/nested/removed.md')
  const base = commit()
  function changed(commit: string, inputs = skills) {
    return python(
      'print(json.dumps([x.decode() for x in select["changed_skills"](' +
      'sys.argv[2], [x.encode() for x in json.loads(sys.argv[3])])]))',
      root, commit, JSON.stringify(inputs),
    )
  }
  expect(changed(base)).toEqual([])
  write('README.md', 'Outside')
  const docs = commit()
  expect(changed(base)).toEqual(['SKILL.md'])
  git('rm', 'a/nested/removed.md')
  write('a/nested/touched.md', 'Inside')
  const nested = commit()
  expect(changed(docs)).toEqual(skills.slice(0, 3))
  write('.gitattributes', '* text')
  const attributes = commit()
  expect(changed(nested)).toEqual(skills)
  symlinkSync('../outside', path.join(root, 'a/link'))
  const linked = commit()
  expect(changed(attributes, skills.slice(2))).toEqual([])
  expect(changed(linked, skills.slice(1))).toEqual(skills.slice(1))
  expect(changed(attributes)).toEqual(skills)
  git('rm', 'a/link')
  commit()
  expect(changed(linked)).toEqual(skills)
  expect(changed(linked, skills.slice(1))).toEqual(skills.slice(1))
  git('update-index', '--add', '--cacheinfo', `160000,${base},a/nested2/module`)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'gitlink')
  expect(changed('HEAD', skills.slice(1))).toEqual(skills.slice(1))
  expect(changed('HEAD', ['a/nested/SKILL.md'])).toEqual([])
})

test('the base needs a matching audit receipt for its exact tree', () => {
  const result = python(`
base = "a" * 40
receipt = "b" * 64
workflow = 11
run = dict(workflow_id=workflow, event="push", conclusion="success",
           head_sha=base, head_branch="main", id=55, run_attempt=1)
job = dict(name="Audit Skills", conclusion="success", steps=[
    dict(name="Scan tracked skills", conclusion="success"),
    dict(name=f"SkillSpector coverage {receipt}", conclusion="success"),
])
def api(path):
    if path.endswith("/99"):
        return {"workflow_id": workflow}
    if "/attempts/1/jobs?" in path:
        assert "/55/" in path
        return {"jobs": [job]}
    if "/commits/" in path:
        return associated
    assert "head_sha=" in path
    return {"workflow_runs": [run]}

associated = []

def can_reuse():
    return select["trusted_base"]("SocketDev/example", "99", base, "main",
                                  receipt, api)
matches = can_reuse()
job["name"] = "Audit Repo Skills"
assert can_reuse()
job["name"] = "Other Skills"
assert not can_reuse()
job["name"] = "Audit Skills"
for workflow in (None, False, 0, "11"):
    run["workflow_id"] = workflow
    assert not can_reuse(), "A missing or invalid workflow ID cannot prove coverage"
workflow = run["workflow_id"] = 11
run["event"] = "pull_request"
from_pr = can_reuse()
run["event"] = "push"
run["head_branch"] = "topic"
from_topic = can_reuse()
run["head_branch"] = "main"
run["workflow_id"] = 12
wrong_workflow = can_reuse()
run["workflow_id"] = 11
job["steps"][0]["conclusion"] = "failure"
no_scan = can_reuse()
job["steps"][0]["conclusion"] = "success"
job["steps"][1]["name"] += "-old"
wrong_receipt = can_reuse()
job["steps"][1]["name"] = f"SkillSpector coverage {receipt}"
head = "c" * 40
run.update(event="pull_request", head_sha=head, head_branch="feature")
associated = [dict(merge_commit_sha=base, merged_at="2026-12-15",
                   base={"ref": "main"}, head={"sha": head})]
from_merged_pr = can_reuse()
job["steps"][0]["conclusion"] = "skipped"
inherited = can_reuse()
associated[0]["merge_commit_sha"] = "d" * 40
different_merge = can_reuse()
print(json.dumps([matches, from_pr, from_topic, wrong_workflow, no_scan,
                  wrong_receipt, from_merged_pr, inherited, different_merge]))
`, repoRoot)
  expect(result).toEqual([
    true, false, false, false, false, false, true, true, false,
  ])
})

test('reuses only verified base results for PRs and the merge queue', () => {
  const result = python(`
skills = [b"a/SKILL.md", b"b/SKILL.md"]
base = "a" * 40
receipt = "b" * 64
env = dict(GITHUB_EVENT_NAME="pull_request", WORKFLOW_SHA=base,
           ImageVersion="20261215.1.0", GITHUB_REPOSITORY="SocketDev/example",
           GITHUB_RUN_ID="99", DEFAULT_BRANCH="main", AUDIT_BASE_REF="main",
           AUDIT_BASE_SHA=base, GH_TOKEN="fixture")
verified = True
parent = base
fetches = []
lookups = []
local = False
everything = False

def git(*args, **kwargs):
    if args[:2] == ("cat-file", "-p"):
        return f"parent {parent}\\nparent {'c' * 40}\\n\\nmerge".encode()
    if args[:2] == ("cat-file", "-e"):
        if not local:
            import subprocess
            raise subprocess.CalledProcessError(1, "git")
        return b""
    if args[0] == "rev-parse":
        return b"1" * 40
    assert args[:2] == ("fetch", "--quiet")
    fetches.append(args[-1])
    return b""

def trusted_base(*args):
    lookups.append(args[2])
    return verified

def changed_skills(commit, names, env):
    assert commit == base and names == skills
    return skills if everything else skills[:1]

scope = select["select"].__globals__
scope.update(git=git, trusted_base=trusted_base, changed_skills=changed_skills)
def evaluate():
    key = select["receipt_key"](env)
    return [item.decode() for item in select["select"](skills, key, env)]

match = evaluate()
verified = False
missing = evaluate()
verified = True
env["SOCKET_LIVE_OSV"] = "true"
live = evaluate()
del env["SOCKET_LIVE_OSV"]
env["GITHUB_EVENT_NAME"] = "push"
push = evaluate()
env["GITHUB_EVENT_NAME"] = "pull_request"
parent = "d" * 40
wrong_parent = evaluate()
env.update(GITHUB_EVENT_NAME="merge_group", AUDIT_BASE_REF="refs/heads/main")
local = True
queue = evaluate()
everything = True
full = evaluate()
assert len(lookups) == 3
env["GITHUB_REPOSITORY"] = "SocketDev/workflows"
self_test = evaluate()
print(json.dumps([match, missing, live, push, wrong_parent, queue, full, self_test,
                  fetches]))
`, repoRoot)
  const all = ['a/SKILL.md', 'b/SKILL.md']
  expect(result).toEqual([
    all.slice(0, 1), all, all, all, all, all.slice(0, 1), all, all,
    Array(2).fill('a'.repeat(40)),
  ])
})

test('rescans when two skills link to a shared script that changes', async () => {
  const { root } = await temporaryRepo()
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  const skills = ['first', 'second', 'third']
  git('init', '-q')
  mkdirSync(path.join(root, 'shared'))
  const script = path.join(root, 'shared/check.sh')
  writeFileSync(script, 'printf old\\n')
  for (const skill of skills) {
    mkdirSync(path.join(root, skill))
    writeFileSync(path.join(root, skill, 'SKILL.md'), '# Example\n')
  }
  for (const skill of skills.slice(0, 2)) {
    symlinkSync('../shared/check.sh', path.join(root, skill, 'check.sh'))
  }
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const base = commit()
  writeFileSync(script, 'printf new\\n')
  commit()
  expect(git('diff', '--name-only', base, 'HEAD')).toBe('shared/check.sh')
  const manifests = skills.map(skill => skill + '/SKILL.md')
  const selected = python(
    'print(json.dumps([item.decode() for item in select["changed_skills"](' +
    'sys.argv[2], [item.encode() for item in json.loads(sys.argv[3])])]))',
    root, base, JSON.stringify(manifests),
  )
  // The selector falls back for links because the target can live outside the skill.
  expect(selected).toEqual(manifests)
})
