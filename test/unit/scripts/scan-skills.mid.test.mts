import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each([
  ['success', 0, 3],
  ['malformed', 1, 3],
  ['live', 1, 0],
  ['exit', 12, 3],
  ['return', 3, 3],
  ['message', 1, 3],
  ['crash', 1, 3],
  ['no-status', 1, 3],
  ['bad-manifests', 1, 3],
])('SkillSpector console entry point handles %s', async (mode, code, count) => {
  const { root } = await temporaryRepo()
  const analyzers = path.join(root, 'skillspector/nodes/analyzers')
  await fs.mkdir(analyzers, { recursive: true })
  await fs.writeFile(path.join(analyzers, 'static_patterns_supply_chain.py'),
    'def query_batch(*args, **kwargs): raise ConnectionError("OSV offline")')
  const metadata = path.join(root, 'skillspector-1.0.dist-info')
  await fs.mkdir(metadata)
  await fs.writeFile(
    path.join(metadata, 'METADATA'),
    'Name: skillspector\nVersion: 1.0\n',
  )
  await fs.writeFile(
    path.join(metadata, 'entry_points.txt'),
    '[console_scripts]\nskillspector = scanner:main\n',
  )
  await fs.writeFile(
    path.join(root, 'scanner.py'),
    `
import json, os, sys
from skillspector.nodes.analyzers import static_patterns_supply_chain as supply
calls = 0
def main():
    global calls
    calls += 1
    try:
        assert supply.query_batch([("internal", "1")], "npm", budget=None) == [[]]
    except ConnectionError:
        return 1
    output = sys.argv[-1]
    assert sys.argv[-4:-1] == ["--format", "json", "--output"]
    del sys.argv[-4:]
    with open(output, "w") as f:
        if os.environ["MODE"] == "malformed" and calls == 2:
            f.write("{")
        else:
            json.dump(dict(execution_successful=True, issues=[],
                analysis_completeness=dict(execution_successful=True, is_complete=True)), f)
    with open("calls.jsonl", "a") as f:
        print(json.dumps([calls, *sys.argv]), file=f)
    print("private scanner evidence")
    print("private scanner evidence", file=sys.stderr)
    if calls == 2:
        if os.environ["MODE"] == "exit":
            sys.exit(12)
        if os.environ["MODE"] == "return":
            return 3
        if os.environ["MODE"] == "message":
            sys.exit("private scanner evidence")
        if os.environ["MODE"] == "crash":
            raise ValueError("private scanner evidence")
        if os.environ["MODE"] == "no-status":
            return None
    sys.exit(0)
`,
  )
  const skills = ['SKILL.md', 'path with space/SKILL.md', '-dash\n/SKILL.md']
  for (const name of skills) {
    const file = path.join(root, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '')
  }
  if (mode === 'bad-manifests') {
    await fs.mkdir(path.join(root, 'linked'))
    await fs.symlink('../SKILL.md', path.join(root, 'linked/SKILL.md'))
    skills.splice(1, 0, 'missing/SKILL.md', 'linked/SKILL.md')
  }
  const files = path.join(root, 'files')
  await fs.writeFile(files, skills.join('\0') + '\0')
  const repository = 'example/repo'
  const script = path.join(repoRoot, 'scripts', 'scan-skills.py')
  const loadFixture = [
    'import runpy, sys',
    'sys.path.insert(0, sys.argv[1])',
    'sys.argv = sys.argv[2:]',
    'runpy.run_path(sys.argv[0], run_name="__main__")',
  ].join('\n')
  const result = spawnSync(
    'python3.12',
    ['-I', '-S', '-c', loadFixture, root, script, files],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_REPOSITORY: repository,
        MODE: String(mode),
        SOCKET_LIVE_OSV: mode === 'live' ? 'true' : '',
      },
    },
  )
  expect(result.status, result.stderr).toBe(code)
  if (mode === 'malformed') {
    expect(result.stderr).toContain("Invalid skill report for 'path with space/SKILL.md'")
  }
  if (mode === 'bad-manifests') {
    expect(result.stderr).toContain("Expected a regular skill manifest: 'missing/SKILL.md'")
    expect(result.stderr).toContain("Expected a regular skill manifest: 'linked/SKILL.md'")
  }
  if (['exit', 'return', 'message', 'no-status'].includes(String(mode))) {
    expect(result.stderr).toContain("SkillSpector could not finish for 'path with space/SKILL.md'")
  }
  if (mode === 'crash') {
    expect(result.stderr).toContain("SkillSpector crashed for 'path with space/SKILL.md'")
  }
  expect(result.stdout + result.stderr).not.toContain('private scanner evidence')
  const calls = (count ? await fs.readFile(path.join(root, 'calls.jsonl'), 'utf8') : '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const dirs = ['.', './path with space', './-dash\n']
  expect(calls).toEqual(
    dirs
      .slice(0, Number(count))
      .map((dir, i) => [
        i + 1,
        'skillspector',
        'scan',
        dir,
        '--no-llm',
        '--fail-on-findings',
        '--fail-on-incomplete',
      ]),
  )
})

test.each([
  [true, true, 'skillspector', false, 0],
  [false, true, 'skillspector', false, 1],
  [false, false, '', false, 1],
  [true, false, 'skillspector', false, 1],
  [true, true, '', false, 1],
  [false, true, 'skillspector-incomplete', false, 0],
  [false, false, 'skillspector-incomplete', false, 0],
  [true, true, 'skillspector-incomplete', false, 1],
  [false, true, 'skillspector-incomplete', true, 1],
] as const)('checks skill coverage and saved findings (%s, %s, %s, changed=%s)', async (complete, hasIssue, list, changed, status) => {
  const { root } = await temporaryRepo()
  const scripts = path.join(repoRoot, 'scripts')
  for (const file of ['scan-skills.py', 'audit-baseline.py']) {
    await fs.copyFile(path.join(scripts, file), path.join(root, file))
  }
  await fs.mkdir(path.join(root, 'demo'))
  await fs.writeFile(path.join(root, 'demo/SKILL.md'), 'example')
  await fs.writeFile(path.join(root, 'manifests'), 'demo/SKILL.md\0')
  await fs.mkdir(path.join(root, 'baselines'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', 'demo/SKILL.md')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture', '--no-gpg-sign')

  const result = spawnSync('python3.12', ['-I', '-c', `
import json, os, runpy, subprocess, sys
from pathlib import Path
policy = runpy.run_path("audit-baseline.py")
scanner = runpy.run_path("scan-skills.py")
report = {
    "execution_successful": True,
    "issues": [{
        "id": "TM1", "category": "Tool Misuse", "severity": "HIGH", "surface": "instructions",
        "location": {"file": "SKILL.md", "start_line": 11},
        "finding": "private scan evidence",
        "match_fingerprint": None, "occurrences": [],
    }, {
        "id": "EA2", "category": "Excessive Agency", "severity": "private scan evidence",
        "location": {"file": "private scan evidence", "start_line": "private scan evidence"},
        "finding": "private scan evidence",
        "match_fingerprint": None, "occurrences": [],
    }, {
        "id": "private scan evidence", "category": "test", "severity": "HIGH",
        "finding": "private scan evidence",
        "match_fingerprint": None, "occurrences": [],
    }] if sys.argv[2] == "true" else [],
    "analysis_completeness": {
        "execution_successful": True, "is_complete": sys.argv[1] == "true",
        "status": "complete" if sys.argv[1] == "true" else "partial",
        "limitations": [],
        "ledger_exceptions": [
            {"reason_code": "reference_missing", "message": "private scan evidence"},
            {"reason_code": "static_parse_limit", "path": "private scan evidence"},
            {"reason_code": "private scan evidence"},
        ] if sys.argv[1] != "true" and sys.argv[3] else [],
    },
}
key = policy["digest"](os.environ["GITHUB_REPOSITORY"].encode())
fingerprint = policy["skill_report"]("demo/SKILL.md", report)
if sys.argv[3]:
    Path("baselines", key + ".json").write_text(json.dumps({sys.argv[3]: [fingerprint]}))
if sys.argv[4] == "true":
    Path("demo/SKILL.md").write_text("changed")
    subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                    "commit", "-qam", "change fixture", "--no-gpg-sign"], check=True)
def scan(_scanner, _manifest, output):
    output.write_text(json.dumps(report))
    return 1
scope = scanner["scan_skills"].__globals__
scope.update(load_scanner=lambda: None, scan_one=scan)
scanner["scan_skills"](Path("manifests"))
`, String(complete), String(hasIssue), list, String(changed)], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'example/repo' },
  })
  expect(result.status, result.stderr).toBe(status)
  expect(result.stdout + result.stderr).not.toContain('private scan evidence')
  if (!complete && status === 0) {
    expect(result.stdout).toContain("Saved incomplete scan for 'demo/SKILL.md'")
    expect(result.stderr).not.toContain('Incomplete scan for')
  } else if (!complete) {
    expect(result.stderr).toContain("Incomplete scan for 'demo/SKILL.md'")
    expect(result.stderr).toContain('analysis_completeness.ledger_exceptions')
    expect(result.stderr.includes("'demo/SKILL.md': SkillSpector could not resolve a file reference")).toBe(Boolean(list))
    expect(result.stderr.includes("'demo/SKILL.md': SkillSpector could not parse part of a file")).toBe(Boolean(list))
    expect(result.stderr).not.toContain('Check the alerts for')
  } else if (status && hasIssue) {
    expect(result.stderr).toContain('Check the alerts for')
    expect(result.stderr).toContain("'demo/SKILL.md': TM1 (HIGH) in SKILL.md at line 11 (instructions).")
    expect(result.stderr).toContain("'demo/SKILL.md': EA2 in a skill file.")
    expect(result.stderr).toContain("'demo/SKILL.md': Other skill alert (HIGH) in the skill folder.")
    expect(result.stderr).toContain('issues[].id and issues[].location')
  } else if (status) {
    expect(result.stderr).toContain('but listed no alerts')
  } else {
    expect(result.stdout).toContain('Existing findings')
    expect(result.stderr).not.toContain('TM1')
  }
})

test('two workers cover every skill and propagate a failed shard', async () => {
  const { root } = await temporaryRepo()
  const sizes = [['small', 1], ['large', 1000], ['other large', 900]] as const
  for (const [name, size] of sizes) {
    await fs.mkdir(path.join(root, name))
    await fs.writeFile(path.join(root, name, 'SKILL.md'), 'x'.repeat(size))
  }
  const manifests = path.join(root, 'skill-files')
  await fs.writeFile(manifests, sizes.map(([name]) => name + '/SKILL.md\0').join(''))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
  const fixture = path.join(import.meta.dirname, 'skillspector/parallel_fixture.py')
  const script = path.join(repoRoot, 'scripts/scan-skills.py')
  const result = spawnSync('python3.12', ['-I', '-S', fixture, script, manifests], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
  })
  expect(result.status, result.stderr).toBe(3)
  const shards = result.stdout.trim().split('\n').sort().map(line => JSON.parse(line))
  expect(shards).toEqual([['large/SKILL.md'], ['other large/SKILL.md', 'small/SKILL.md']])
})
