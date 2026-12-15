import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'
import { initUpstream } from '../../../scripts/init-upstream.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

async function fixture() {
  const paths = await temporaryRepo()
  const source = path.join(paths.root, 'release')
  await fs.mkdir(source)
  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: source, encoding: 'utf8' }).trim()
  }
  git('init', '--quiet')
  git('config', 'uploadpack.allowFilter', 'true')
  await fs.writeFile(path.join(source, 'action.yml'), 'name: fixture\n')
  await fs.writeFile(path.join(source, 'unused'), 'omit')
  git('add', '.')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.org',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'fixture',
  )
  git('-c', 'tag.gpgSign=false', 'tag', 'v1')
  const sha = git('rev-parse', 'HEAD')
  const config = `[submodule "upstream/demo"]
    url = ${pathToFileURL(source).href}
    branch = v1
    ref = ${sha}
    sparse-checkout = /action.yml
`
  return { paths, sha, config, git }
}

test('checks out the pinned files at depth one', async () => {
  const { paths, config, sha } = await fixture()
  await fs.writeFile(paths.gitmodules, config)
  await initUpstream('demo', paths)
  const cwd = path.join(paths.upstream, 'demo')
  expect((await fs.readdir(cwd)).sort()).toEqual(['.git', 'action.yml'])
  expect(
    execFileSync('git', ['rev-parse', '--is-shallow-repository', 'HEAD'], {
      cwd,
      encoding: 'utf8',
    })
      .trim()
      .split('\n'),
  ).toEqual(['true', sha])
})

test('rejects a moved tag and cleans up the partial checkout', async () => {
  const { paths, config, sha } = await fixture()
  await fs.writeFile(paths.gitmodules, config.replace(sha, '0'.repeat(40)))
  await expect(initUpstream('demo', paths)).rejects.toThrow('no longer matches')
  expect(await fs.readdir(paths.upstream)).toEqual([])
})

test('rejects names outside the upstream directory', async () => {
  await expect(initUpstream('../outside')).rejects.toThrow('reference name')
})

test('refreshes a clean checkout and preserves local edits', async () => {
  const { paths, sha, config, git } = await fixture()
  await fs.writeFile(paths.gitmodules, config)
  await initUpstream('demo', paths)
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.org',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-qm',
    'next release',
  )
  git('-c', 'tag.gpgSign=false', 'tag', 'v2')
  const next = git('rev-parse', 'HEAD')
  await fs.writeFile(
    paths.gitmodules,
    config.replace(sha, next).replace('branch = v1', 'branch = v2'),
  )
  await initUpstream('demo', paths)
  const cwd = path.join(paths.upstream, 'demo')
  expect(
    execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
    }).trim(),
  ).toBe(next)
  expect(
    execFileSync('git', ['rev-parse', 'refs/tags/v2^{commit}'], {
      cwd,
      encoding: 'utf8',
    }).trim(),
  ).toBe(next)
  expect(
    execFileSync('git', ['config', '--get-all', 'remote.origin.fetch'], {
      cwd,
      encoding: 'utf8',
    }).trim(),
  ).toBe('+refs/tags/v2:refs/tags/v2')
  const action = path.join(cwd, 'action.yml')
  await fs.writeFile(action, 'local edit')
  await expect(initUpstream('demo', paths)).rejects.toThrow('local changes')
  expect(await fs.readFile(action, 'utf8')).toBe('local edit')
})

test('preserves untracked edits hidden by local Git settings', async () => {
  const { paths, config } = await fixture()
  await fs.writeFile(paths.gitmodules, config)
  await initUpstream('demo', paths)
  const cwd = path.join(paths.upstream, 'demo')
  execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd })
  const file = path.join(cwd, 'notes')
  await fs.writeFile(file, 'local notes')
  await expect(initUpstream('demo', paths)).rejects.toThrow('local changes')
  expect(await fs.readFile(file, 'utf8')).toBe('local notes')
})
