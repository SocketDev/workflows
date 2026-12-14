import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each([
  ['example/repo', 'reviewed', true],
  ['example/repo', 'modified', false],
  ['SocketDev/other', 'reviewed', false],
])('checks the repo and content for %s (%s)', async (repository, content, approved) => {
  const { root } = await temporaryRepo()
  const inputs = path.join(root, 'audit-files')
  const script = path.join(repoRoot, 'scripts/reviewed-triggers.py')
  writeFileSync(path.join(root, 'example.yaml'), content)
  writeFileSync(inputs, 'example.yaml\0other name.yaml\0')
  execFileSync('python3.12', ['-I', '-c', [
    'import hashlib, runpy, sys',
    'from pathlib import Path',
    'module = runpy.run_path(sys.argv[1])',
    'key = hashlib.sha256(b"example/repo" + bytes(1) + b"example.yaml").hexdigest()',
    'module["partition"](Path("audit-files"), {key: hashlib.sha256(b"reviewed").hexdigest()})',
  ].join('\n'), script], {
    cwd: root, env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repository },
  })
  expect(readFileSync(inputs + '.reviewed', 'utf8')).toBe(approved ? 'example.yaml\0' : '')
  expect(readFileSync(inputs, 'utf8')).toBe(
    approved ? 'other name.yaml\0' : 'example.yaml\0other name.yaml\0',
  )
})
