import { execFileSync, spawnSync } from 'node:child_process'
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

test.each(['tracked', 'missing', 'untracked', 'link', 'outside'])(
  'checks a %s hook against the event commit',
  async mode => {
    const { source, root, destination, run } = await fixture('AGENTS.md')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: source })
    const name = '.claude/settings.json'
    const command = mode === 'outside' ? '../outside.sh' : 'bash "${CLAUDE_PROJECT_DIR:-.}/scripts/check.sh"'
    await fs.mkdir(path.join(source, '.claude'))
    await fs.writeFile(path.join(source, name), JSON.stringify({
      hooks: { PreToolUse: [{ hooks: [{ type: 'command', command }] }] },
    }))
    await fs.writeFile(path.join(root, 'files'), name + '\0')
    const script = path.join(source, 'scripts/check.sh')
    await fs.mkdir(path.dirname(script))
    if (mode === 'tracked') await fs.writeFile(script, 'echo event')
    if (mode === 'link') await fs.symlink('../AGENTS.md', script)
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'event')
    if (mode === 'untracked') await fs.writeFile(script, 'echo local')
    if (mode !== 'tracked') {
      await expect(run()).rejects.toThrow(/hook/)
      return
    }
    await fs.unlink(script)
    await run()
    expect(await fs.readFile(path.join(destination, 'scripts/check.sh'), 'utf8')).toBe('echo event')
  },
)

test.each(['socket-test-fake-token', 'socket-lib-test-fake-token'])(
  'only normalizes the exact quoted fixture %s in the scan copy',
  async marker => {
    const { source, destination, run } = await fixture('AGENTS.md')
    const text = `"Bearer ${marker}" "Bearer ${marker}-extra" "Bearer other-value"`
    await fs.writeFile(path.join(source, 'AGENTS.md'), text)
    await run()
    expect(await fs.readFile(path.join(source, 'AGENTS.md'), 'utf8')).toBe(text)
    expect(await fs.readFile(path.join(destination, 'CLAUDE.md'), 'utf8')).toBe(
      text.replace(marker, 'YOUR_TOKEN_HERE'),
    )
  },
)

test.each([
  [
    'plugins/demo/hooks/hooks.json',
    'plugins/demo/scripts/check.sh',
    { command: 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/check.sh"' },
  ],
  [
    '.claude/settings.json',
    'scripts/check.sh',
    { command: 'bash', args: ['${CLAUDE_PROJECT_DIR}/scripts/check.sh'] },
  ],
])('scans the script referenced by %s', async (name, script, hook) => {
  const { source, root, destination, run } = await fixture('AGENTS.md')
  const manifest = path.join(source, name)
  const implementation = path.join(source, script)
  await fs.mkdir(path.dirname(manifest), { recursive: true })
  await fs.mkdir(path.dirname(implementation), { recursive: true })
  await fs.writeFile(manifest, JSON.stringify({
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', ...hook }] }] },
  }))
  // Synthetic match for the pinned scanner's GitHub-token rule.
  const marker = 'ghp_' + 'aB3dF7hJ9kLmN2pQrS4tUvWxYz1bC5eG8iKq'
  await fs.writeFile(implementation, '#!/bin/sh\nTOKEN=' + marker + '\n')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source })
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'event')
  await fs.unlink(implementation)
  await fs.writeFile(path.join(root, 'files'), name + '\0')

  await run()
  expect((await fs.readFile(path.join(destination, script), 'utf8')).includes(marker)).toBe(true)
  const config = JSON.parse(await fs.readFile(path.join(destination, 'settings.json'), 'utf8'))
  expect(config.hooks.PreToolUse[0].hooks[0].command).toBe('./' + script)

  const scanner = process.env.AGENTSHIELD_BIN
  if (scanner) {
    const report = spawnSync(scanner, ['scan', '--path', destination, '--format', 'json'], {
      encoding: 'utf8',
    })
    expect(report.error).toBeUndefined()
    const findings = JSON.parse(report.stdout).findings.map(({ id, file }: { id: string; file: string }) => ({ id, file }))
    expect(findings).toContainEqual({ id: expect.stringMatching(/^secrets-github-pat-/), file: script })
  }
})
