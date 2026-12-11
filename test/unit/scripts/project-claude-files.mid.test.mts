import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { projectClaudeFiles } from '../../../scripts/project-claude-files.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

async function fixture(target: string) {
  const { root } = await temporaryRepo()
  const source = path.join(root, 'source')
  const destination = path.join(root, 'projection')
  const files = path.join(root, 'files')
  await fs.mkdir(source)
  execFileSync('git', ['init', '-q'], { cwd: source })
  await fs.writeFile(path.join(source, 'AGENTS.md'), 'Tracked instructions')
  await fs.symlink(target, path.join(source, 'CLAUDE.md'))
  execFileSync('git', ['add', '.'], { cwd: source })
  await fs.writeFile(files, 'CLAUDE.md\0')
  return {
    source, root, destination,
    run: () => projectClaudeFiles(source, files, destination),
  }
}

test('projects a tracked file link as regular file contents', async () => {
  const { destination, run } = await fixture('AGENTS.md')
  await run()
  const projected = path.join(destination, 'CLAUDE.md')
  expect((await fs.lstat(projected)).isFile()).toBe(true)
  expect(await fs.readFile(projected, 'utf8')).toBe('Tracked instructions')
  expect(await fs.readdir(destination)).toEqual(['CLAUDE.md'])
})

test.each(['../outside', 'untracked'])(
  'rejects a Claude link to %s before copying its contents',
  async (target) => {
    const { destination, source, run } = await fixture(target)
    await fs.writeFile(path.resolve(source, target), 'Private fixture')
    await expect(run()).rejects.toThrow()
    expect(await fs.readdir(destination)).toEqual([])
  },
)
