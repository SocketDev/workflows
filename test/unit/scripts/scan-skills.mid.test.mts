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
    if os.environ["MODE"] == "malformed":
        output = sys.argv[-1]
        assert sys.argv[-4:-1] == ["--format", "json", "--output"]
        del sys.argv[-4:]
        with open(output, "w") as f:
            if calls == 2:
                f.write("{")
            else:
                json.dump(dict(execution_successful=True, issues=[],
                    analysis_completeness=dict(execution_successful=True, is_complete=True)), f)
    print(json.dumps([calls, *sys.argv]))
    if calls == 2:
        if os.environ["MODE"] == "exit":
            sys.exit(12)
        if os.environ["MODE"] == "return":
            return 3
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
  const scripts = path.join(repoRoot, 'scripts')
  if (mode === 'malformed') {
    const key = createHash('sha256').update(repository).digest('hex')
    for (const name of ['scan-skills.py', 'audit-baseline.py']) {
      await fs.copyFile(path.join(scripts, name), path.join(root, name))
    }
    await fs.mkdir(path.join(root, 'baselines'))
    await fs.writeFile(path.join(root, 'baselines', key + '.json'), JSON.stringify({ skillspector: ['example'] }))
  }
  const script = path.join(mode === 'malformed' ? root : scripts, 'scan-skills.py')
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
  const calls = result.stdout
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
  [true, true, 'skillspector', 0],
  [false, true, 'skillspector', 1],
  [true, false, 'skillspector', 1],
  [false, true, 'skillspector-incomplete', 0],
  [false, false, 'skillspector-incomplete', 0],
  [true, true, 'skillspector-incomplete', 1],
])('honors saved skill findings only from the list for their coverage (%s, %s, %s)', async (complete, hasIssue, list, status) => {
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
import json, os, runpy, sys
from pathlib import Path
policy = runpy.run_path("audit-baseline.py")
scanner = runpy.run_path("scan-skills.py")
report = {
    "execution_successful": True,
    "issues": [{
        "category": "test", "severity": "high", "finding": "sample",
        "match_fingerprint": None, "occurrences": [],
    }] if sys.argv[2] == "true" else [],
    "analysis_completeness": {
        "execution_successful": True, "is_complete": sys.argv[1] == "true",
        "status": "complete" if sys.argv[1] == "true" else "partial",
        "limitations": [],
    },
}
key = policy["digest"](os.environ["GITHUB_REPOSITORY"].encode())
fingerprint = policy["skill_report"]("demo/SKILL.md", report)
Path("baselines", key + ".json").write_text(json.dumps({sys.argv[3]: [fingerprint]}))
def scan(_scanner, _manifest, output):
    output.write_text(json.dumps(report))
    return 1
scope = scanner["scan_skills"].__globals__
scope.update(load_scanner=lambda: None, scan_one=scan)
scanner["scan_skills"](Path("manifests"))
`, String(complete), String(hasIssue), list], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'example/repo' },
  })
  expect(result.status, result.stderr).toBe(status)
  if (status) {
    expect(result.stderr).toContain('Review new or changed findings')
  } else {
    expect(result.stdout).toContain('Existing findings')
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
