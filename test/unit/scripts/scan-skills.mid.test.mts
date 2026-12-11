import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each([
  ['success', 0, 3],
  ['exit', 12, 2],
  ['return', 3, 2],
])('SkillSpector console entry point handles %s', async (mode, code, count) => {
  const { root } = await temporaryRepo()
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
calls = 0
def main():
    global calls
    calls += 1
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
    ['-I', '-c', loadFixture, root, script, files],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, MODE: String(mode) },
    },
  )
  expect(result.status, result.stderr).toBe(code)
  const calls = result.stdout
    .trim()
    .split('\n')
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
