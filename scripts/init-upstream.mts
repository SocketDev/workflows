import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { repoPaths } from './paths/repo.mts'

export async function initUpstream(
  name: string | undefined,
  paths = repoPaths(),
) {
  if (!name || !/^[a-z0-9-]+$/.test(name)) {
    throw new Error(
      'Pass a reference name from .gitmodules, such as actions-checkout.',
    )
  }
  function git(args: string[], cwd = paths.root): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }
  function field(key: string): string {
    return git([
      'config',
      '--file',
      paths.gitmodules,
      '--get-all',
      `submodule.upstream/${name}.${key}`,
    ])
  }

  const ref = field('ref')
  if (!/^[a-f0-9]{40}$/.test(ref)) throw new Error('Expected a full Git commit SHA.')
  const url = field('url')
  const tag = field('branch')
  const tagRef = 'refs/tags/' + tag
  const destination = path.join(paths.upstream, name)

  function checkout(dir: string, revision: string) {
    if (git(['rev-parse', revision + '^{commit}'], dir) !== ref) {
      throw new Error(`The tag for ${name} no longer matches ${ref}.`)
    }
    const patterns = field('sparse-checkout').split('\n')
    git(['sparse-checkout', 'set', '--no-cone', ...patterns], dir)
    git(['checkout', '--detach', ref], dir)
  }

  if (existsSync(destination)) {
    if (
      !lstatSync(destination).isDirectory() ||
      !existsSync(path.join(destination, '.git')) ||
      git(['remote', 'get-url', 'origin'], destination) !== url
    ) {
      throw new Error(`Expected an upstream clone of ${url} at ${destination}.`)
    }
    if (git(['status', '--porcelain', '--untracked-files=all'], destination)) {
      throw new Error(`Save local changes in ${destination} before refreshing.`)
    }
    git(
      ['fetch', '--depth=1', '--no-tags', 'origin', tagRef],
      destination,
    )
    checkout(destination, 'FETCH_HEAD')
    // Keep a refreshed clone pointed at the same tag as a fresh clone.
    git(['update-ref', tagRef, 'FETCH_HEAD'], destination)
    git(
      ['config', 'remote.origin.fetch', '+' + tagRef + ':' + tagRef],
      destination,
    )
    return
  }
  await fs.mkdir(paths.upstream, { recursive: true })
  const temporary = await fs.mkdtemp(destination + '-')
  try {
    git([
      'clone',
      '--depth=1',
      '--single-branch',
      '--branch',
      tag,
      '--filter=blob:none',
      '--no-checkout',
      url,
      temporary,
    ])
    checkout(temporary, 'HEAD')
    await fs.rename(temporary, destination)
  } finally {
    await fs.rm(temporary, { recursive: true, force: true })
  }
}

if (import.meta.main) await initUpstream(process.argv[2])
