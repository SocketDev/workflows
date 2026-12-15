import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each([
  ['success', 0, 3],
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
  const script = path.join(repoRoot, 'scripts/scan-skills.py')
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
      env: { ...process.env, MODE: String(mode), SOCKET_LIVE_OSV: mode === 'live' ? 'true' : '' },
    },
  )
  expect(result.status, result.stderr).toBe(code)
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
