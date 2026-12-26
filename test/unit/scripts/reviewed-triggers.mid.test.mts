import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { partition } from '../../../scripts/reviewed-triggers.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each([
  ['example/repo', 'current', true],
  ['example/repo', 'next', true],
  ['example/repo', 'modified', false],
  ['SocketDev/other', 'current', false],
  ['SocketDev/other', 'next', false],
])('checks the repo and content for %s (%s)', async (repository, content, approved) => {
  const { root } = await temporaryRepo()
  const inputs = path.join(root, 'audit-files')
  const filename = path.join(root, 'example.yaml')
  writeFileSync(filename, content)
  writeFileSync(inputs, filename + '\0other name.yaml\0')
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const reviewed = new Map([
    [digest('example/repo\0' + filename), { current: digest('current'), next: digest('next') }],
  ])
  partition(inputs, repository, reviewed)
  expect(readFileSync(inputs + '.reviewed', 'utf8')).toBe(approved ? filename + '\0' : '')
  expect(readFileSync(inputs, 'utf8')).toBe(
    approved ? 'other name.yaml\0' : filename + '\0other name.yaml\0',
  )
})

test.each([
  { repo: 'SocketDev/example', file: 'claude-comment.yml', approved: true },
  { repo: 'SocketDev/another', file: 'claude-comment.yml', approved: true },
  { repo: 'SocketDev/example', file: 'other/claude-comment.yml', approved: true },
  { repo: 'example/repo', file: 'claude-comment.yml', approved: false },
  { repo: 'SocketDev/example', file: 'moved.yml', approved: false },
  { repo: 'SocketDev/example', file: 'claude-comment.yml', edit: 'whitespace', approved: false },
  { repo: 'SocketDev/example', file: 'claude-comment.yml', edit: 'remote call', approved: false },
  { repo: 'SocketDev/example', file: 'claude-comment.yml', link: true, approved: false },
])('checks the approved caller in $repo at $file (approved=$approved)', async ({
  repo, file, edit, link, approved,
}) => {
  const { root } = await temporaryRepo()
  const source = path.join(repoRoot, 'approved-workflows/claude-comment.yml')
  const caller = `.github/workflows/${file}`
  const target = path.join(root, caller)
  mkdirSync(path.dirname(target), { recursive: true })
  if (link) {
    symlinkSync(source, target)
  } else {
    const contents = edit === 'remote call'
      ? 'jobs:\n  example:\n    uses: example/elsewhere/.github/workflows/claude-comment.yml@master\n'
      : readFileSync(source, 'utf8') + (edit ? '\n' : '')
    writeFileSync(target, contents)
  }
  const inputs = path.join(root, 'audit-files')
  writeFileSync(inputs, caller + '\0')
  execFileSync(process.execPath, [path.join(repoRoot, 'scripts/reviewed-triggers.mts'), inputs], {
    cwd: root,
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repo },
  })
  expect(readFileSync(inputs + '.reviewed', 'utf8')).toBe(approved ? caller + '\0' : '')
  expect(readFileSync(inputs, 'utf8')).toBe(approved ? '' : caller + '\0')
})
