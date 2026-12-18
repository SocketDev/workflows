import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../../helpers/repo.mts'

const declaration = 'one/SKILL.inputs.json'
const script = 'shared/check script.sh'
const guide = 'shared/guide.md'

async function fixture() {
  const { root } = await temporaryRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  function commit() {
    git('add', '-A')
    git('-c', 'user.name=Example', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture', '--no-gpg-sign')
    return git('rev-parse', 'HEAD')
  }
  const write = (name: string, text: string) => writeFileSync(path.join(root, name), text)
  git('init', '-q')
  for (const dir of ['shared', 'one', 'two', 'other']) mkdirSync(path.join(root, dir))
  for (const dir of ['one', 'two', 'other']) write(dir + '/SKILL.md', 'sample')
  write(declaration, JSON.stringify([guide, script]))
  write('two/SKILL.inputs.json', JSON.stringify([script]))
  write(script, 'echo sample')
  chmodSync(path.join(root, script), 0o755)
  write(guide, 'guide')
  const base = commit()
  function python(code: string, ...args: string[]) {
    return execFileSync('python3.12', ['-I', '-B', '-c', `
import json, os, runpy, sys
from pathlib import Path
scripts = Path(sys.argv[1])
manifest = 'one/SKILL.md'
${code}
`, path.join(repoRoot, 'scripts'), ...args], { cwd: root, encoding: 'utf8' }).trim()
  }
  function selected(from: string) {
    return JSON.parse(python(`
selector = runpy.run_path(str(scripts / "skillspector/select-skills.py"))
skills = [b"one/SKILL.md", b"two/SKILL.md", b"other/SKILL.md"]
print(json.dumps([os.fsdecode(name) for name in selector["changed_skills"](sys.argv[2], skills)]))
`, from))
  }
  const pin = () => python(`
policy = runpy.run_path(str(scripts / "audit-baseline.py"))
coverage = dict(execution_successful=True, is_complete=True, status="complete", limitations=[])
report = dict(execution_successful=True, analysis_completeness=coverage, issues=[])
print(policy["skill_report"](manifest, report))
`)
  return { root, write, base, commit, python, selected, pin }
}

test('shared edits, deletions and declaration changes select just their consumers', async () => {
  const { root, write, base, commit, selected } = await fixture()
  write('README.md', 'unrelated')
  const docs = commit()
  expect(selected(base)).toEqual([])
  write(guide, 'updated')
  const updated = commit()
  expect(selected(docs)).toEqual(['one/SKILL.md'])
  write(script, 'new script')
  const changed = commit()
  expect(selected(updated)).toEqual(['one/SKILL.md', 'two/SKILL.md'])
  rmSync(path.join(root, script))
  const deleted = commit()
  expect(selected(changed)).toEqual(['one/SKILL.md', 'two/SKILL.md'])
  rmSync(path.join(root, declaration))
  commit()
  expect(selected(deleted)).toEqual(['one/SKILL.md'])
})

test('scans committed bytes in isolation, checks coverage and invalidates a saved review', async () => {
  const { root, write, commit, python, pin } = await fixture()
  const original = pin()
  write('other/check script.sh', 'echo other')
  write(declaration, JSON.stringify([script, 'other/check script.sh', guide]))
  commit()
  const expanded = pin()
  expect(expanded).not.toBe(original)
  write(script, 'uncommitted')
  python(`
scanner = runpy.run_path(str(scripts / "scan-skills.py"))
cwd = Path.cwd()
def scan():
    assert sys.argv[2] == "./one"
    copy = Path("one/shared-inputs")
    assert (copy / "shared/check script.sh").read_text() == "echo sample"
    assert (copy / "other/check script.sh").read_text() == "echo other"
    assert (copy / "shared/guide.md").read_text() == "guide"
    assert Path("one/SKILL.md").read_text() == "sample"
    Path(sys.argv[-1]).write_text(json.dumps(dict(components=components)))
    return 0

components = [{"path": "shared-inputs/" + name} for name in
              ("shared/check script.sh", "shared/guide.md", "other/check script.sh")]
assert scanner["scan_one"](scan, manifest, Path("report.json")) == 0
assert Path.cwd() == cwd
components.pop()
try:
    scanner["scan_one"](scan, manifest, Path("report.json"))
except scanner["SharedInputError"]:
    assert Path.cwd() == cwd
else:
    raise AssertionError("Accepted missing scanner coverage")
components.append({"path": ["invalid"]})
try:
    scanner["scan_one"](scan, manifest, "report.json")
except scanner["SharedInputError"]:
    assert Path.cwd() == cwd
else:
    raise AssertionError("Accepted invalid scanner coverage")
`)
  expect(existsSync(path.join(root, 'one/shared-inputs'))).toBe(false)
  expect(pin()).toBe(expanded)
  commit()
  expect(pin()).not.toBe(expanded)
})

test('mode-only edits invalidate reviews and select all consumers', async () => {
  const { root, commit, selected, pin, base } = await fixture()
  const before = pin()
  chmodSync(path.join(root, script), 0o644)
  commit()
  expect(selected(base)).toEqual(['one/SKILL.md', 'two/SKILL.md'])
  expect(pin()).not.toBe(before)
})

test('rejects changed declarations, links inside a skill and a reserved folder', async () => {
  const { root, write, python } = await fixture()
  function blocked() {
    python(`
scanner = runpy.run_path(str(scripts / "scan-skills.py"))
def unexpected():
    raise AssertionError("Started the scanner with invalid inputs")
try:
    scanner["scan_one"](unexpected, manifest, Path("report.json"))
except scanner["SharedInputError"]:
    pass
else:
    raise AssertionError("Accepted invalid inputs")
`)
  }
  write(declaration, JSON.stringify([guide]))
  blocked()
  write(declaration, JSON.stringify([guide, script]))
  const link = path.join(root, 'one/link')
  symlinkSync('../shared/guide.md', link)
  blocked()
  rmSync(link)
  mkdirSync(path.join(root, 'one/shared-inputs'))
  blocked()
})

test('a missing declaration blob forces a scan even with a trusted base', async () => {
  const { python, write, commit, base } = await fixture()
  write(declaration, JSON.stringify([script]))
  commit()
  python(`
selector = runpy.run_path(str(scripts / "skillspector/select-skills.py"))
git = selector["git"]
probes = []
def blobless(*args, **kwargs):
    if args[0] == "cat-file":
        assert kwargs["env"]["GIT_NO_LAZY_FETCH"] == "1"
        probes.append(args)
        raise OSError("missing blob")
    return git(*args, **kwargs)

selector["shared_changes"].__globals__["git"] = blobless
skills = [b"one/SKILL.md", b"two/SKILL.md", b"other/SKILL.md"]
assert selector["changed_skills"](sys.argv[2], skills) == skills[:2]
assert len(probes) == 1
`, base)
})

test('refuses invalid lists, links, directories, missing files and untracked inputs', async () => {
  const { root, commit, python, write } = await fixture()
  symlinkSync('guide.md', path.join(root, 'shared/link'))
  write('shared/large', 'x'.repeat(4 * 1024 * 1024 + 1))
  commit()
  write('shared/untracked', 'example')
  python(`
inputs = runpy.run_path(str(scripts / "skillspector/inputs.py"))
for value in [None, {}, [], [1], ["."], ["../file"], ["shared/../file"], ["one/SKILL.md"],
              ["one/note"], [".Git/index"], ["shared//name"], ["./file"], ["/tmp/file"],
              ["shared/zero\\u200bwidth"], ["shared/SKILL.md"],
              ["duplicate", "duplicate"], ["x"] * 65, ["x" * 65536]]:
    try:
        inputs["parse_inputs"](json.dumps(value).encode(), Path("one"))
    except ValueError:
        continue
    raise AssertionError("Accepted invalid input")
`)
  for (const name of ['shared/link', 'shared', 'shared/missing', 'shared/large', 'shared/untracked']) {
    write(declaration, JSON.stringify([name]))
    const untracked = path.join(root, 'shared/untracked')
    rmSync(untracked)
    commit()
    write('shared/untracked', 'example')
    python(`
inputs = runpy.run_path(str(scripts / "skillspector/inputs.py"))
try:
    inputs["tracked_inputs"](manifest)
except ValueError:
    pass
else:
    raise AssertionError("Accepted unsafe source")
`)
  }
})
